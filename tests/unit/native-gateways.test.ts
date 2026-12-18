import test from "node:test";
import assert from "node:assert/strict";
import {
  gateway,
  gatewayModels,
  gatewayBalance,
  supplierModel,
  routeSuppliers,
  supplierList,
  operation,
  supplierChoices,
} from "../../open-sse/config/nativeGateways.ts";

test("gateway balances include RouterAI credits and zero, never invent a missing balance", () => {
  assert.equal(gatewayBalance({ data: { credits: 1.125 } }), 1.125);
  assert.equal(gatewayBalance({ data: { credits: 0 } }), 0);
  assert.equal(gatewayBalance({ balance: "22.50" }), 22.5);
  assert.equal(gatewayBalance({ data: { total_credits: 4, total_usage: 3 } }), 1);
  for (const bad of [false, null, "", " ", [], {}, Infinity])
    assert.equal(gatewayBalance({ credits: bad }), undefined);
});
test("four distinct native gateways, never accept an arbitrary origin", () => {
  for (const id of ["routerai", "polza", "proxyapi", "aitunnel"]) {
    assert.match(gateway(id)!.base, /^https:\/\/[^/]+\/(api\/)?v1$/);
  }
  assert.equal(gateway("__proto__"), undefined);
  assert.equal(gateway("constructor"), undefined);
  assert.equal(gateway("openai"), undefined);
});
test("automatic requests are preserved; ordered requests stay inside the operator list", () => {
  const b = { model: "vendor/model", provider: { sort: "price" }, messages: [] };
  assert.deepEqual(routeSuppliers("routerai", b, {}), b);
  for (const id of ["routerai", "aitunnel", "polza"]) {
    const next = routeSuppliers(id, b, { "vendor/model": ["Azure", "AWS"] });
    assert.deepEqual(next.provider, {
      only: ["Azure", "AWS"],
      order: ["Azure", "AWS"],
      allow_fallbacks: id === "polza",
    });
    assert.equal(b.provider.sort, "price");
    assert.deepEqual(routeSuppliers(id, b, { "vendor/model": ["A"] }).provider, {
      only: ["A"],
      order: ["A"],
      allow_fallbacks: false,
    });
  }
});
test("only supplier aliases for supported gateways use the base live catalog entry", () => {
  const name = "openai/gpt-4o-mini";
  const alias = name + "@provider=azure";
  for (const id of ["routerai", "aitunnel", "polza"]) {
    assert.equal(supplierModel(id, alias), name);
    assert.equal(supplierModel(id, name), name);
    assert.equal(supplierModel(id, name + "@version"), name + "@version");
    assert.equal(
      supplierModel(id, name + "@provider=azure&other=1"),
      name + "@provider=azure&other=1"
    );
  }
  for (const id of ["proxyapi", "openai", "__proto__"])
    assert.equal(supplierModel(id, alias), alias);
});
test("alias selection cannot override an operator pin", () => {
  const b = { model: "openai/test@provider=a" };
  assert.equal(routeSuppliers("routerai", b, {}).model, "openai/test");
  assert.throws(() => routeSuppliers("routerai", b, { "openai/test": ["b"] }));
  assert.throws(() => routeSuppliers("proxyapi", b, {}));
  assert.throws(() => supplierList(["a", "a"]));
  assert.throws(() => supplierList(["../test"]));
});
test("catalog keeps nested IDs and identifies input vs output", () => {
  const models = gatewayModels("polza", {
    data: [
      {
        id: "org/one/v2",
        architecture: { input_modalities: ["image"], output_modalities: ["text"] },
      },
      { id: "org/two", architecture: { output_modalities: ["image"] } },
      { id: "org/three", type: "3d", architecture: { output_modalities: ["3d"] } },
      { id: "org/four", architecture: { output_modalities: ["video"] } },
    ],
  });
  assert.deepEqual(
    models.map((m) => m.id),
    ["org/one/v2", "org/two", "org/three", "org/four"]
  );
  assert.deepEqual(
    models.map((m) => m.supportedEndpoints),
    [["chat"], ["images"], ["3d"], ["videos"]]
  );
});
test("provider discovery uses the vendor identifiers", () => {
  assert.equal(
    supplierChoices("routerai", {
      data: { endpoints: [{ tag: "aws", provider_name: "Bedrock" }] },
    })[0].id,
    "aws"
  );
  assert.equal(
    supplierChoices("aitunnel", { preferences: true, providers: [{ slug: "claude-on-aws" }] })[0]
      .id,
    "claude-on-aws"
  );
  assert.deepEqual(
    supplierChoices("aitunnel", { preferences: false, providers: [{ slug: "ignored" }] }),
    []
  );
});
test("native image and asynchronous routes differ; management is never eligible", () => {
  assert.equal(operation("routerai", "images/generations"), "images");
  assert.equal(operation("polza", "images/generations"), "images/generations");
  assert.equal(operation("routerai", "3d/generations"), "3d");
  assert.equal(operation("polza", "3d/generations"), "media");
  assert.equal(operation("proxyapi", "3d/generations"), undefined);
  assert.equal(operation("aitunnel", "videos/generations"), "videos");
  assert.equal(operation("routerai", "../../api/keys"), undefined);
});
test("Polza exposes names and per-million RUB on the model detail API", () => {
  assert.deepEqual(
    supplierChoices("polza", {
      providers: [{ name: "venice", pricing: { prompt_per_million: "18.24927000" } }],
    }),
    [{ id: "venice", name: "venice", price: "18.24927" }]
  );
});
test("specialty catalogs use explicit declarations and only infer from bare ProxyAPI IDs", () => {
  const cases = gatewayModels("polza", {
    data: [
      { id: "tts", type: "tts", endpoints: ["/api/v1/audio/speech"] },
      {
        id: "listen",
        type: "stt",
        architecture: { output_modalities: ["text"] },
        endpoints: ["/api/v1/audio/transcriptions"],
      },
      {
        id: "suno",
        type: "music",
        architecture: { output_modalities: ["audio"] },
        endpoints: ["/api/v1/media"],
      },
      { id: "classify", type: "classification", endpoints: ["/api/v1/systemone"] },
    ],
  });
  assert.deepEqual(
    cases.map((m) => m.supportedEndpoints),
    [["audio-speech"], ["audio-transcriptions"], ["music"], ["decisions"]]
  );
  assert.equal(operation("polza", "systemone"), "systemone");
  const list = gatewayModels("proxyapi", [
    "openai/gpt-image-2",
    "google/veo-3",
    "openai/whisper-1",
    "openai/gpt-4o-mini-tts",
    "openai/text-embedding-3-small",
    "openai/gpt-5",
  ]);
  assert.deepEqual(
    list.map((m) => m.supportedEndpoints),
    [["images"], ["videos"], ["audio-transcriptions"], ["audio-speech"], ["embeddings"], ["chat"]]
  );
  const tunnel = gatewayModels("aitunnel", ["one", "two"], {
    speech: { one: {}, private: {} },
    chat: { two: {} },
    images: { two: {} },
  });
  assert.deepEqual(
    tunnel.map((m) => m.supportedEndpoints),
    [["audio-speech"], ["chat", "images"]]
  );
});
