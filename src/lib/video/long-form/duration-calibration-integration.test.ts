import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { evaluateNarrationDuration, narrationWordBudget, resolveWordsPerSecond } from "./duration-budget";
import { buildStrictPercentDurationSpec, getCalibratedWordsPerMinute } from "./duration-target-guard";

test("Brian en español (140 WPM): prueba obligatoria 5, 10, 15, 20, 25 y 30 min (±3%)", () => {
  const brian = { voiceId: "nPczCjzI2devNBz1zQrb", language: "es" };
  assert.equal(getCalibratedWordsPerMinute(brian.voiceId, brian.language), 140);
  assert.equal(Math.round(resolveWordsPerSecond(brian) * 60), 140);

  for (const minutes of [5, 10, 15, 20, 25, 30]) {
    const targetSec = minutes * 60;
    const budget = narrationWordBudget(targetSec, brian);
    assert.equal(budget.totalWords, minutes * 140, `${minutes} min debe pedir ${minutes * 140} palabras`);
    const spec = buildStrictPercentDurationSpec(minutes, 0.03);
    const evalExact = evaluateNarrationDuration(budget.totalWords, targetSec, brian);
    assert.equal(evalExact.withinStrict3Pct, true);
    assert.ok(evalExact.estimatedSeconds >= spec.minSeconds && evalExact.estimatedSeconds <= spec.maxSeconds);
  }

  // Referencias explícitas
  assert.equal(narrationWordBudget(1500, brian).totalWords, 3500);
  assert.equal(narrationWordBudget(1800, brian).totalWords, 4200);
  assert.equal(buildStrictPercentDurationSpec(30, 0.03).minSeconds, 1746);
  assert.equal(buildStrictPercentDurationSpec(30, 0.03).maxSeconds, 1854);

  // Caso real Producción A (3,140 palabras -> 22.43 min) debe ser rechazado por ±3%
  const prodA = evaluateNarrationDuration(3140, 1800, brian);
  assert.equal(prodA.withinStrict3Pct, false);
  assert.equal(prodA.withinHardTolerance, false);
});

test("otras voces e idiomas usan su calibración específica (sin constante global única)", () => {
  assert.equal(getCalibratedWordsPerMinute("otra-voz", "es"), 145);
  assert.equal(getCalibratedWordsPerMinute("otra-voz", "en"), 150);
  assert.notEqual(
    narrationWordBudget(1800, { voiceId: "nPczCjzI2devNBz1zQrb", language: "es" }).totalWords,
    narrationWordBudget(1800, { voiceId: "otra-voz", language: "en" }).totalWords,
  );
  // Sin opciones conserva compatibilidad histórica de 2.5 palabras/s
  assert.equal(resolveWordsPerSecond(), 2.5);
  assert.equal(narrationWordBudget(180).totalWords, 450);
});

test("script-jobs.ts propaga voiceId a generateDocumentaryScript()", () => {
  const src = fs.readFileSync(path.join(process.cwd(), "src/lib/video/long-form/script-jobs.ts"), "utf8");
  assert.match(src, /voiceId\s*:\s*fields\.voiceId/);
});
