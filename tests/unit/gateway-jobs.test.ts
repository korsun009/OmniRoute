import test from "node:test";
import assert from "node:assert/strict";
import { issueJob, readJob, upstreamBody, safeJobId } from "../../src/lib/providers/gatewayJobs.ts";
const job = {
  connection: "c",
  key: "k",
  model: "polza/tripo3d/p1",
  operation: "3d/generations",
  id: "a-b",
  expires: Date.now() + 10000,
};
test("tickets bind key, model, operation and connection with expiry and integrity", () => {
  const token = issueJob(job, "test-only");
  assert.deepEqual(readJob(token, "test-only", "k"), job);
  assert.throws(() => readJob(token, "test-only", "x"));
  assert.throws(() => readJob(token.slice(0, -4) + "ZZZZ", "test-only", "k"));
  assert.throws(() => readJob(token, "wrong-key", "k"));
  assert.throws(() => readJob(issueJob({ ...job, expires: 1 }, "test-only"), "test-only", "k"));
  assert.throws(() => issueJob(job, ""));
  for (const id of ["..", "/admin", "https://invalid", "%2f", "?a", ""])
    assert.equal(safeJobId(id), false);
});
test("Polza media input and native options survive without leaking the gateway prefix", () => {
  assert.deepEqual(
    upstreamBody("polza", "media", { model: "polza/tripo3d/p1", image_url: "xyz" }),
    { model: "tripo3d/p1", input: { image_url: "xyz" }, async: true }
  );
  assert.deepEqual(
    upstreamBody("polza", "media", { model: "polza/x", input: { prompt: "abc" }, async: false }),
    { model: "x", input: { prompt: "abc" }, async: false }
  );
  assert.deepEqual(
    upstreamBody("routerai", "images", { model: "routerai/x/y", prompt: "p", seed: 3 }),
    { model: "x/y", prompt: "p", seed: 3 }
  );
});
