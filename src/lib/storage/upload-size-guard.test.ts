import assert from "node:assert/strict";
import test from "node:test";
import {
  computeSafeVideoBitrateKbps,
  estimateMp4SizeBytes,
  evaluateStorageUploadPlan,
  SUPABASE_DEFAULT_OBJECT_LIMIT_BYTES,
} from "./upload-size-guard";

test("detecta caso real Extraterrestres V2 (1,087,296,603 bytes > 1 GiB) y calcula bitrate seguro", () => {
  const plan = evaluateStorageUploadPlan({
    durationSeconds: 1500,
    videoBitrateKbps: 5600,
    audioBitrateKbps: 192,
    actualBytes: 1_087_296_603,
  });

  assert.equal(plan.fitsWithinLimit, false);
  assert.equal(plan.recommendedMethod, "transcode_required");
  assert.ok(plan.safeMaxVideoBitrateKbps >= 4000 && plan.safeMaxVideoBitrateKbps <= 5000);

  const projectedAfter = estimateMp4SizeBytes({
    durationSeconds: 1500,
    videoBitrateKbps: plan.safeMaxVideoBitrateKbps,
    audioBitrateKbps: 192,
  });
  assert.ok(projectedAfter < SUPABASE_DEFAULT_OBJECT_LIMIT_BYTES * 0.9);
});

test("recomienda TUS para archivos grandes dentro del límite y standard para archivos pequeños", () => {
  const largeOk = evaluateStorageUploadPlan({
    durationSeconds: 1345,
    videoBitrateKbps: 4200,
    actualBytes: 902 * 1024 * 1024,
  });
  assert.equal(largeOk.fitsWithinLimit, true);
  assert.equal(largeOk.recommendedMethod, "tus_resumable");

  const small = evaluateStorageUploadPlan({
    durationSeconds: 30,
    videoBitrateKbps: 3500,
    actualBytes: 15 * 1024 * 1024,
  });
  assert.equal(small.fitsWithinLimit, true);
  assert.equal(small.recommendedMethod, "standard");
});

test("computeSafeVideoBitrateKbps mantiene siempre un piso mínimo válido (>= 800 kbps)", () => {
  const br = computeSafeVideoBitrateKbps({ durationSeconds: 7200, audioBitrateKbps: 192 });
  assert.ok(br >= 800);
});
