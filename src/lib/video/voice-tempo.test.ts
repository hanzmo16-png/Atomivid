import assert from "node:assert/strict";
import test from "node:test";
import { canAdjustTempoLocally, LOCAL_TEMPO_MAX, LOCAL_TEMPO_MIN } from "./voice-tempo";

test("canAdjustTempoLocally allows natural tempo range and rejects extremes or no-ops", () => {
  assert.equal(canAdjustTempoLocally(1.0), false, "no-op tempo should skip ffmpeg");
  assert.equal(canAdjustTempoLocally(1.003), false, "tiny delta should skip ffmpeg");
  assert.equal(canAdjustTempoLocally(1.05), true);
  assert.equal(canAdjustTempoLocally(LOCAL_TEMPO_MAX), true);
  assert.equal(canAdjustTempoLocally(LOCAL_TEMPO_MIN), true);
  assert.equal(canAdjustTempoLocally(1.30), false, "too fast sounds robotic");
  assert.equal(canAdjustTempoLocally(0.8), false, "too slow sounds unnatural");
  assert.equal(canAdjustTempoLocally(Number.NaN), false);
});
