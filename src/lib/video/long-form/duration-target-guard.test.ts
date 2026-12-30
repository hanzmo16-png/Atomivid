import assert from "node:assert/strict";
import test from "node:test";
import {
  buildDurationTargetSpec,
  canAffordEditorialExpansion,
  evaluateStrictNarrationDuration,
} from "./duration-target-guard";

test("detecta caso real Producción A (22.43 min vs 30 min) y calcula palabras exactas con WPM observado", () => {
  const spec = buildDurationTargetSpec(30, 60); // 29:00–31:00
  const res = evaluateStrictNarrationDuration({
    measuredSeconds: 22.43 * 60,
    totalWords: 3140,
    spec,
  });
  assert.equal(res.status, "too_short");
  assert.equal(res.minSeconds, 29 * 60);
  assert.equal(res.maxSeconds, 31 * 60);
  assert.ok(res.observedWordsPerMinute >= 139 && res.observedWordsPerMinute <= 141);
  assert.ok(res.recommendedAdditionalWords >= 1000 && res.recommendedAdditionalWords <= 1120);
  assert.ok(res.recommendedExpansionBeats >= 3);
});

test("valida tolerancia estricta 24:30–25:30 para documentales de 25 minutos", () => {
  const spec = buildDurationTargetSpec(25, 30);
  assert.equal(spec.minSeconds, 1470);
  assert.equal(spec.maxSeconds, 1530);

  const ok = evaluateStrictNarrationDuration({ measuredSeconds: 1500, totalWords: 3500, spec });
  assert.equal(ok.status, "within_tolerance");
  assert.equal(ok.recommendedAdditionalWords, 0);

  const short = evaluateStrictNarrationDuration({ measuredSeconds: 1440, totalWords: 3360, spec });
  assert.equal(short.status, "too_short");
  assert.ok(short.recommendedAdditionalWords > 100);

  const long = evaluateStrictNarrationDuration({ measuredSeconds: 1560, totalWords: 3640, spec });
  assert.equal(long.status, "too_long");
  assert.equal(long.recommendedAdditionalWords, 0);
});

test("controla presupuesto antes de ampliar editorialmente", () => {
  const ok = canAffordEditorialExpansion({ additionalWords: 1000, remainingBudgetUsd: 5.0 });
  assert.equal(ok.allowed, true);
  assert.ok(ok.estimatedUsd > 0 && ok.estimatedUsd < 5.0);

  const blocked = canAffordEditorialExpansion({ additionalWords: 1000, remainingBudgetUsd: 0.5 });
  assert.equal(blocked.allowed, false);
});
