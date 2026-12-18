import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { randomUUID } from "node:crypto";

// Exercise actual request, ticket and transport code without a database or network.
const files = {
  "@/lib/providers/gatewayJobs": "src/lib/providers/gatewayJobs.ts",
  "@/lib/providers/gatewayTransport": "src/lib/providers/gatewayTransport.ts",
  "@omniroute/open-sse/config/nativeGateways.ts": "open-sse/config/nativeGateways.ts",
  "@omniroute/open-sse/config/gatewayContracts.ts": "open-sse/config/gatewayContracts.ts",
};
const calls = [],
  policies = [],
  costs = [],
  receipts = new Set();
let owner = "key-a",
  blocked = false,
  via = false,
  proxy = null,
  deny = false,
  reply;
const stub = {
  getApiKeyRequestScope: async () => ({ apiKeyId: owner }),
  enforceClientApiRouteAuth: async () => null,
  enforceApiKeyPolicy: async (req, model, opts) => {
    assert.ok(model.includes("/"));
    policies.push([req.method, new URL(req.url).pathname, opts.existingGatewayOperation]);
    return {
      apiKeyInfo: { id: owner },
      rejection: deny ? new Response(null, { status: 403 }) : null,
    };
  },
  resolveKeyConnectionScope: async () => ({ allowedConnections: ["conn"] }),
  getProviderCredentialsWithQuotaPreflight: async () => ({
    apiKey: "fixture",
    connectionId: "conn",
  }),
  isAllRateLimitedCredentials: () => false,
  isKeyScopeBlockedCredentials: () => false,
  rateLimitedProviderResponse: () => null,
  readRouteJsonBody: (r) => r.json(),
  recordSpecialtyCallLog: async () => {},
  recordSpecialtyRequestUsage: async () => {},
  recordCost: (_, v) => costs.push(v),
  recordUnpricedBudgetUsage: () => {},
  claimGatewayReceipt: ({ id }) => {
    if (receipts.has(id)) return false;
    receipts.add(id);
    return true;
  },
  hasBlockingProxyAssignment: () => blocked,
  resolveProxyForConnection: async () => ({ proxy }),
  runWithProxyContext: (_, fn) => {
    via = true;
    return fn();
  },
  runWithDirectFetchContext: (fn) => {
    via = false;
    return fn();
  },
};
globalThis.__gatewayFixture = stub;
const mock =
  "data:text/javascript," +
  encodeURIComponent(
    "export const {" + Object.keys(stub).join(",") + "}=globalThis.__gatewayFixture;"
  );
const hooks = registerHooks({
  resolve(id, context, next) {
    if (Object.hasOwn(files, id))
      return { url: new URL("../../" + files[id], import.meta.url).href, shortCircuit: true };
    if (id.startsWith("@/") || id.startsWith("@omniroute/") || id === "./rateLimit")
      return { url: mock, shortCircuit: true };
    return next(id, context);
  },
});
const { tryGateway, followGatewayJob } =
  await import("../../src/app/api/v1/_shared/nativeGateway.ts");
const { gatewayFetch } = await import("../../src/lib/providers/gatewayTransport.ts");
hooks.deregister();
delete globalThis.__gatewayFixture;
const request = (path, body) =>
  new Request(
    "https://test.invalid/v1/" + path,
    body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : {}
  );
test("native jobs, connection policy and physical route", async (t) => {
  process.env.JWT_SECRET = randomUUID();
  process.env.OMNIROUTE_RUB_PER_USD = "100";
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push({ url, init, via });
    return reply instanceof Response ? reply : Response.json(reply);
  });
  await assert.rejects(gatewayFetch("routerai", "conn", "https://invalid.invalid/api/v1", {}));
  blocked = true;
  await assert.rejects(gatewayFetch("routerai", "conn", "https://routerai.ru/api/v1/files", {}));
  assert.equal(calls.length, 0);
  blocked = false;
  proxy = { type: "http" };
  reply = { id: "source", status: "pending" };
  const result = await tryGateway(
    request("videos", { model: "routerai/vendor/movie" }),
    "videos/generations"
  );
  const job = await result.json();
  assert.ok(job.id && job.id !== "source");
  assert.equal(calls.at(-1).via, true);
  assert.equal(calls.at(-1).init.redirect, "error");
  owner = "wrong";
  assert.equal((await followGatewayJob(request("videos/" + job.id), job.id)).status, 404);
  assert.equal(calls.length, 1);
  owner = "key-a";
  proxy = null;
  reply = {
    id: "source",
    status: "completed",
    usage: { cost: 12 },
    videos: ["https://routerai.ru/api/v1/videos/source/content?index=2"],
  };
  for (let i = 0; i < 2; i++) {
    const poll = await followGatewayJob(request("videos/" + job.id), job.id);
    assert.equal((await poll.json()).videos[0], job.polling_url + "/content?index=2");
  }
  assert.deepEqual(costs, [0.12]);
  assert.equal(calls.at(-1).via, false);
  reply = new Response("movie", { headers: { "Content-Type": "video/mp4" } });
  assert.equal(
    await (
      await followGatewayJob(request("videos/" + job.id + "/content?index=2"), job.id, true)
    ).text(),
    "movie"
  );
  assert.equal(calls.at(-1).url, "https://routerai.ru/api/v1/videos/source/content?index=2");
  reply = { taskId: "pending-image", status: "pending" };
  const image = await (
    await tryGateway(
      request("images/generations", { model: "polza/image-a", prompt: "test" }),
      "images/generations"
    )
  ).json();
  assert.equal(calls.at(-1).url, "https://polza.ai/api/v2/images/generations");
  reply = { data: [{ id: "extend" }] };
  const path = "gateway-jobs/" + image.id + "/operations";
  const ops = await followGatewayJob(request(path), image.id, "operations");
  assert.deepEqual(await ops.json(), reply);
  assert.equal(calls.at(-1).url, "https://polza.ai/api/v1/media/pending-image/operations");
  const count = calls.length;
  deny = true;
  assert.equal(
    (await followGatewayJob(request(path, { operation: "extend" }), image.id, "operations")).status,
    403
  );
  assert.equal(calls.length, count);
  deny = false;
  reply = { id: "child", status: "processing" };
  const child = await followGatewayJob(
    request(path, { operation: "extend" }),
    image.id,
    "operations"
  );
  assert.deepEqual(policies.at(-1), ["POST", "/v1/images/generations", undefined]);
  assert.notEqual((await child.json()).id, image.id);
  reply = { id: "transcript", status: "processing" };
  const audio = await (
    await tryGateway(
      request("audio/transcriptions", { model: "polza/vendor/speech", file: "fixture" }),
      "audio/transcriptions"
    )
  ).json();
  const analysisPath = "gateway-jobs/" + audio.id + "/analysis";
  const data = { model: "polza/vendor/chat", messages: [{ role: "user", content: "summarize" }] };
  const invalid = await followGatewayJob(
    request(analysisPath, { ...data, model: "routerai/other" }),
    audio.id,
    "analysis"
  );
  assert.equal(invalid.status, 400);
  reply = { content: "short", usage: { cost_rub: 3 } };
  const summary = await followGatewayJob(request(analysisPath, data), audio.id, "analysis");
  assert.equal((await summary.json()).content, "short");
  assert.deepEqual(policies.slice(-2), [
    ["POST", "/v1/audio/transcriptions", undefined],
    ["POST", "/v1/chat/completions", undefined],
  ]);
  assert.equal(
    calls.at(-1).url,
    "https://polza.ai/api/v1/audio/transcriptions/transcript/analysis"
  );
  assert.equal(JSON.parse(calls.at(-1).init.body).model, "vendor/chat");
  reply = new Response("private error text", { status: 429, headers: { "retry-after": "12" } });
  const err = await followGatewayJob(request(path), image.id, "operations");
  assert.equal(err.status, 429);
  assert.equal(err.headers.get("retry-after"), "12");
  assert.ok(!(await err.text()).includes("private error text"));
});
