import assert from "node:assert/strict";
import { test } from "node:test";
import { createResourcePressureTracker } from "../../open-sse/utils/resourcePressurePolicy.ts";

const mb = 1024 ** 2;

function replay(limit: number, heapLimit: number, current: number, file: number, used: number) {
  const tracker = createResourcePressureTracker();
  for (let i = 1; i <= 3; i++) {
    tracker.observe({
      observedAtMs: i * 1000,
      v8: { heapUsedBytes: used * mb, heapLimitBytes: heapLimit * mb },
      process: {
        rssBytes: current * mb,
        externalBytes: 193 * mb,
        arrayBuffersBytes: 169 * mb,
        availableBytes: null,
        constrainedBytes: limit * mb,
      },
      cgroup: {
        currentBytes: current * mb,
        fileBytes: file * mb,
        maxBytes: limit * mb,
        highBytes: null,
        events: null,
      },
      psi: null,
    });
  }
  return tracker.getState();
}

test("small-server profile admits the observed peaks and still rejects real pressure", () => {
  for (const [current, file, used] of [
    [911, 9, 379],
    [866, 16, 336],
  ]) {
    const before = replay(920, 1024, current, file, used);
    assert.equal(before.severity, "critical");
    assert.equal(before.reason, "cgroup_ratio");
    assert.equal(replay(1152, 576, current, file, used).severity, "normal");
  }
  assert.equal(replay(1152, 576, 1100, 9, 379).severity, "critical");
  assert.equal(replay(1152, 576, 902, 9, 560).severity, "critical");
});
