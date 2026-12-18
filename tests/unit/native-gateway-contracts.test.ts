import { test } from "node:test";
import assert from "node:assert/strict";
import { gatewayModels, routeSuppliers } from "../../open-sse/config/nativeGateways.ts";
import {
  routerEdit,
  gatewayUsage,
  normalizeGatewayResult,
  downloadSuffix,
  localizeJob,
  operationBody,
  readBoundedJson,
  resourcePath,
} from "../../open-sse/config/gatewayContracts.ts";

test("DeepSeek IDs keep vendor, revision and supplier in their correct fields", () => {
  for (const id of ["polza", "routerai", "aitunnel", "proxyapi"]) {
    const model = "deepseek/deepseek-v3.2";
    const rows = gatewayModels(id, {
      data: [{ id: model, architecture: { output_modalities: ["text"] } }],
    });
    assert.equal(rows[0].id, model);
    assert.ok(rows[0].supportedEndpoints.includes("chat"));
    if (id !== "proxyapi")
      assert.deepEqual(routeSuppliers(id, { model: model + "@provider=alpha" }, {}).provider, {
        order: ["alpha"],
        only: ["alpha"],
        allow_fallbacks: false,
      });
  }
});
test("rubles never become raw dollars; missing rate is unpriced, zero is reported", () => {
  for (const id of ["routerai", "polza", "aitunnel"]) {
    const u = gatewayUsage(id, { cost: 3, prompt_tokens: 22 }, 100);
    assert.deepEqual(u, { cost_rub: 3, cost_usd: 0.03, prompt_tokens: 22 });
    assert.equal(gatewayUsage(id, { cost: 3 }, 0).cost_usd, undefined);
    assert.equal(gatewayUsage(id, { cost_rub: 0 }, 90).cost_usd, 0);
    assert.equal(gatewayUsage(id, { cost_rub: 3, cost: 3, cost_usd: 0.02 }, 100).cost_usd, 0.02);
  }
  assert.equal(gatewayUsage("proxyapi", { cost_rub: 6 }, 100).cost_usd, 0.06);
  assert.equal(gatewayUsage("proxyapi", { cost: 6 }, 100).cost_usd, undefined);
});
test("normalizes streaming usage across arbitrary UTF8 chunks without buffering all events", async () => {
  const source =
    'data: {"choices":[{"delta":{"content":"Привет"}}]}\r\n\r\ndata: {"usage":{"cost":2}}\n\ndata: [DONE]\n\n';
  const s = new ReadableStream({
    start(c) {
      for (const b of new TextEncoder().encode(source)) c.enqueue(Uint8Array.of(b));
      c.close();
    },
  });
  const r = await normalizeGatewayResult(
    "routerai",
    new Response(s, { headers: { "Content-Type": "text/event-stream", "Content-Length": "123" } }),
    100
  );
  assert.equal(r.headers.get("content-length"), null);
  assert.equal(await r.text(), source.replace('"cost":2', '"cost_rub":2,"cost_usd":0.02'));
});
test("download selectors, operation IDs and asset destinations cannot escape the owner job", () => {
  assert.equal(downloadSuffix("videos", new URLSearchParams("index=1")), "/content?index=1");
  assert.equal(downloadSuffix("3d", new URLSearchParams("asset=glb")), "/content?asset=glb");
  for (const q of ["index=-1", "asset=../x", "index=0&index=1", "url=https://evil", "asset=x"])
    assert.throws(() => downloadSuffix("videos", new URLSearchParams(q)));
  const row = localizeJob(
    { id: "j1", unsigned_urls: ["https://api.proxyapi.ru/v1/videos/j1/content?index=1"] },
    "https://api.proxyapi.ru/v1/videos",
    "j1",
    "opaque"
  );
  assert.equal(row.unsigned_urls[0], "/v1/gateway-jobs/opaque/content?index=1");
  assert.equal(row.id, "opaque");
  assert.throws(() => operationBody({ operation: "../new" }));
  assert.throws(() => operationBody({ operation: "extend", model: "other" }));
  assert.deepEqual(operationBody({ operation: "extend", params: { prompt: "next" } }), {
    operation: "extend",
    params: { prompt: "next" },
    async: true,
  });
});
test("resource API is fixed, only documented operations are enabled", () => {
  assert.equal(resourcePath("routerai", "files", "GET", "f1", "content"), "files/f1/content");
  assert.equal(resourcePath("polza", "voices", "DELETE", "v1"), "media/voices/v1");
  assert.equal(resourcePath("polza", "files", "POST"), "storage/upload");
  assert.throws(() => resourcePath("polza", "files", "GET", ".."));
  assert.throws(() => resourcePath("routerai", "voices", "POST"));
  assert.throws(() => resourcePath("polza", "files", "POST", "id", "rotate"));
});
test("enforces response cap even without an advertised length", async () => {
  await assert.rejects(readBoundedJson(new Response('{"x":"1234"}'), 4));
  assert.deepEqual(await readBoundedJson(new Response('{"x":0}'), 32), { x: 0 });
});

test("RouterAI edit maps the SDK's multipart input, mask and file references", async () => {
  const form = new FormData();
  form.append("image[]", new Blob(["test"], { type: "image/png" }), "a.png");
  form.append("image[]", "rai_file_sample");
  form.append("mask", new Blob(["mask"], { type: "image/png" }), "mask.png");
  form.append("n", "2");
  const result = await routerEdit(form, "routerai/vendor/model");
  assert.deepEqual(result.input_references, [
    { type: "image_url", image_url: { url: "data:image/png;base64,dGVzdA==" } },
    { type: "file", file: { file_id: "rai_file_sample" } },
  ]);
  assert.equal(result["n"], 2);
  assert.deepEqual(result["mask"], {
    type: "image_url",
    image_url: { url: "data:image/png;base64,bWFzaw==" },
  });
  await assert.rejects(routerEdit({ image: "file:///etc/hosts" }, "model"));
});
test("Polza pending image tasks do not expose the vendor ticket", () => {
  const job = localizeJob(
    { taskId: "pending123" },
    "https://polza.ai/api/v1/media",
    "pending123",
    "opaque"
  );
  assert.equal("taskId" in job, false);
  assert.equal(job.id, "opaque");
});
