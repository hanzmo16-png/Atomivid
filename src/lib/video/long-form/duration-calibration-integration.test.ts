import assert from "node:assert/strict";
import test from "node:test";
import { evaluateNarrationDuration, narrationWordBudget, resolveWordsPerSecond } from "./duration-budget";
import { buildStrictPercentDurationSpec, getCalibratedWordsPerMinute } from "./duration-target-guard";

test("Brian en español usa calibración real de 140 WPM -> 4,200 palabras para 30 min", () => {
  const brian = { voiceId: "nPczCjzI2devNBz1zQrb", language: "es" };
  assert.equal(getCalibratedWordsPerMinute(brian.voiceId, brian.language), 140);
  assert.equal(Math.round(resolveWordsPerSecond(brian) * 60), 140);

  const budget = narrationWordBudget(1800, brian);
  assert.equal(budget.totalWords, 4200);
  assert.equal(budget.beats, 20);
  assert.equal(budget.wordsPerBeat, 210);
});

test("valida tolerancia comercial estricta ±3% (1,746–1,854 s) para 30 min", () => {
  const brian = { voiceId: "nPczCjzI2devNBz1zQrb", language: "es" };
  const spec = buildStrictPercentDurationSpec(30, 0.03);
  assert.equal(spec.minSeconds, 1746);
  assert.equal(spec.maxSeconds, 1854);

  const exact = evaluateNarrationDuration(4200, 1800, brian);
  assert.equal(exact.withinStrict3Pct, true);
  assert.equal(Math.round(exact.estimatedSeconds), 1800);

  // Caso real Producción A (3,140 palabras -> 22.43 min) debe ser rechazado por ±3%
  const prodA = evaluateNarrationDuration(3140, 1800, brian);
  assert.equal(prodA.withinStrict3Pct, false);
  assert.equal(prodA.withinHardTolerance, false);
  assert.ok(prodA.estimatedSeconds < 1400);
});

test("sin opciones de voz conserva compatibilidad histórica de 2.5 palabras/s", () => {
  assert.equal(resolveWordsPerSecond(), 2.5);
  assert.equal(narrationWordBudget(180).totalWords, 450);
});
