import assert from "node:assert/strict";
import test from "node:test";
import { evaluateVisualCorrespondence } from "./correspondence";

test("evaluateVisualCorrespondence separates all 5 axes cleanly on a valid diverse shot", () => {
  const r = evaluateVisualCorrespondence({
    shotId: "scene-2-s1",
    segmentId: "scene-2",
    genre: "reel",
    provenance: "ai_recreation",
    license: "CLEARED",
    plannedSegmentTag: "segment:scene-2",
    window: { segmentId: "scene-2", from: 0, to: 1 },
    shotMidRatio: 0.5,
    narrationText: "Las bolsas globales colapsarían mientras la moneda pierde valor.",
    assetVisualDescription: "panicked stock exchange trading floor red screens wide shot",
    previousVisualDescriptions: ["crisis command center radar screens low angle"],
    pixelVerified: false,
  });
  assert.equal(r.provenanceOk, true);
  assert.equal(r.temporalOk, true);
  assert.equal(r.thematicOk, true);
  assert.equal(r.visualEffective, "unverified");
  assert.equal(r.diversityOk, true);
  assert.equal(r.circularValidationFlag, false);
  assert.equal(r.issues.length, 0);
});

test("evaluateVisualCorrespondence catches circular self-validation, repetition, wrong segment, window, and license", () => {
  const circular = evaluateVisualCorrespondence({
    shotId: "s1", segmentId: "scene-0", genre: "reel", provenance: "ai_recreation", license: "CLEARED",
    plannedSegmentTag: "segment:scene-0", window: { segmentId: "scene-0", from: 0, to: 1 }, shotMidRatio: 0.5,
    narrationText: "Una señal extraterrestre llegó hoy.",
    assetVisualDescription: "Una señal extraterrestre llegó hoy.",
    previousVisualDescriptions: [],
  });
  assert.equal(circular.circularValidationFlag, true);
  assert.equal(circular.thematicOk, false);

  const skyRepetition = evaluateVisualCorrespondence({
    shotId: "s7", segmentId: "scene-7", genre: "reel", provenance: "ai_recreation", license: "CLEARED",
    plannedSegmentTag: "segment:scene-7", window: { segmentId: "scene-7", from: 0, to: 1 }, shotMidRatio: 0.5,
    narrationText: "Alguien contestó al otro lado.",
    assetVisualDescription: "vast starry night sky over dark mountain horizon",
    previousVisualDescriptions: ["radio telescope dish under starry night sky"],
  });
  assert.equal(skyRepetition.diversityOk, false);

  const badWindow = evaluateVisualCorrespondence({
    shotId: "s2", segmentId: "scene-2", genre: "reel", provenance: "ai_recreation", license: "NEEDS_REVIEW",
    plannedSegmentTag: "segment:scene-9", window: { segmentId: "scene-2", from: 0, to: 0.3 }, shotMidRatio: 0.8,
    narrationText: "Los gobiernos cierran transmisiones.",
    assetVisualDescription: "government crisis room monitors",
    previousVisualDescriptions: [],
  });
  assert.equal(badWindow.provenanceOk, false);
  assert.equal(badWindow.temporalOk, false);
});
