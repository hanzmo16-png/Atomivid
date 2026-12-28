import assert from "node:assert/strict";
import test from "node:test";
import { buildEntertainmentNarrativeGuidance } from "./entertainment-mode";
import { buildDocumentaryVisualBible, buildNichePhotographyPrompt } from "./niche-profiles";
import {
  auditVisualUniquenessPlan,
  canonicalVisualIdentity,
  countNarrativeCuriosityEvents,
  DocumentConceptTracker,
  diversifyStockQueries,
  evaluatePreSpendCreativeGate,
  extractVisualConcepts,
  PROVIDER_QUALITY_MATRIX,
  recommendVisualProvider,
  type PlannedVisualSlot,
} from "./visual-uniqueness-guard";

test("Fase 15+ unicidad visual: ignora crop/zoom/speed y exige mínimo 90% / objetivo 95%", () => {
  assert.equal(
    canonicalVisualIdentity("pexels-video-12345_zoom?w=1920&crop=1"),
    canonicalVisualIdentity("pexels-video-12345_slow?speed=0.8"),
  );

  // 88% (17/20? no, 17/20 = 85%; 17/19 ≈ 89.5%) must FAIL the new 90% gate!
  const eightyFivePlan: PlannedVisualSlot[] = Array.from({ length: 20 }, (_, i) => ({
    sceneId: `s-${i + 1}`,
    chapterId: `c-${Math.floor(i / 5) + 1}`,
    canonicalAssetKey: i < 17 ? `unique-${i + 1}` : `unique-${i - 16}`,
    mediaType: "video",
  }));
  const audit85 = auditVisualUniquenessPlan(eightyFivePlan);
  assert.equal(audit85.uniqueRatio, 0.85);
  assert.equal(audit85.targetMet90, false, "85% ya NO aprueba el nuevo mínimo de 90%");
  assert.ok(audit85.blockers.some((b) => b.includes("90%")));

  // 95% (19/20) passes both 90% minimum and 95% stretch target.
  const ninetyFivePlan: PlannedVisualSlot[] = Array.from({ length: 20 }, (_, i) => ({
    sceneId: `s-${i + 1}`,
    chapterId: `c-${Math.floor(i / 5) + 1}`,
    canonicalAssetKey: i < 19 ? `unique-${i + 1}` : "unique-1",
    mediaType: i % 3 === 0 ? "image" : "video",
  }));
  const audit95 = auditVisualUniquenessPlan(ninetyFivePlan);
  assert.equal(audit95.uniqueRatio, 0.95);
  assert.equal(audit95.targetMet90, true);
  assert.equal(audit95.stretchMet95, true);
  assert.deepEqual(audit95.blockers, []);
});

test("Cuotas por concepto específico: bloquea spam de radiotelescopios, pero permite dispensa literal", () => {
  assert.deepEqual(
    extractVisualConcepts("Massive radio telescope parabolic dish under twilight sky"),
    ["radio_telescope_dish"],
  );
  // Broad concepts ("science", "space", "universe") must NOT trigger specific-object caps.
  assert.deepEqual(
    extractVisualConcepts("Deep scientific exploration of the mysterious universe"),
    [],
  );

  const tracker = new DocumentConceptTracker({ totalPlannedScenes: 30, maxConceptShare: 0.06, minQuotaPerConcept: 2 });
  assert.equal(tracker.limitPerConcept, 2);

  // First appearance allowed.
  const c1 = tracker.checkCandidate("radio telescope dish in Atacama", "La búsqueda de señales lleva décadas.");
  assert.equal(c1.allowed, true);
  tracker.record({ sceneId: "s1", text: "radio telescope dish in Atacama", framing: "wide", lighting: "blue hour" });

  // Consecutive antenna WITHOUT literal mention -> blocked!
  const c2 = tracker.checkCandidate("antenna array under stars", "Nadie sabe si estamos solos.");
  assert.equal(c2.allowed, false);
  if (!c2.allowed) assert.equal(c2.reason, "CONCEPT_CONSECUTIVE");

  // Consecutive antenna WITH literal mention -> waived!
  const c2Literal = tracker.checkCandidate("radio telescope dish at night", "Un radiotelescopio registró la señal Wow en 1977.");
  assert.equal(c2Literal.allowed, true);
  if (c2Literal.allowed) assert.ok(c2Literal.waivedByNarration.includes("radio_telescope_dish"));

  // Non-antenna scene resets consecutive tracker.
  tracker.record({ sceneId: "s2", text: "hydrothermal vents deep ocean floor", framing: "macro", lighting: "low key" });

  // Second non-consecutive appearance allowed, hits quota (2/2).
  assert.equal(tracker.checkCandidate("parabolic dish silhouette", "Escuchamos el cosmos.").allowed, true);
  tracker.record({ sceneId: "s3", text: "parabolic dish silhouette" });
  tracker.record({ sceneId: "s4", text: "polar ice core laboratory" });

  // Third appearance without literal mention -> quota exceeded!
  const cOver = tracker.checkCandidate("radio telescope array", "El universo parece vacío.");
  assert.equal(cOver.allowed, false);
  if (!cOver.allowed) assert.equal(cOver.reason, "CONCEPT_QUOTA_EXCEEDED");

  // Dynamic negative terms include saturated radio telescope cliché!
  assert.ok(tracker.avoidPromptTerms().some((t) => /radio telescope/i.test(t)));
});

test("Biblia Visual science_universe elimina sesgo fijo de radiotelescopio e inyecta memoria negativa dinámica", () => {
  const bible = buildDocumentaryVisualBible({ topic: "¿Estamos solos en el universo?", niche: "science_universe" });
  assert.ok(
    !bible.preferredMotifs.some((m) => /radio telescope/i.test(m)),
    "preferredMotifs no debe fijar radiotelescopios por defecto",
  );
  const prompt = buildNichePhotographyPrompt({
    visualIntent: "deep hydrothermal vent glowing minerals",
    bible,
    avoidObjects: ["radio telescope dishes, parabolic antennas"],
    lastFraming: "wide aerial",
    lastLighting: "bright daylight",
    timeOfDay: "blue hour",
    visualModality: "ai_recreation",
  });
  assert.ok(prompt.includes("radio telescope dishes"));
  assert.ok(prompt.includes('different camera framing than "wide aerial"'));
  assert.ok(prompt.includes('shift lighting mood relative to "bright daylight"'));
});

test("Diversificación de consultas y matriz de proveedores por calidad/consistencia/costo", () => {
  const q0 = diversifyStockQueries("deep space nebula", 0, ["observatory"]);
  const q1 = diversifyStockQueries("deep space nebula", 1, ["observatory"]);
  assert.ok(q0.length >= 3);
  assert.notEqual(q0[0], q1[0]);

  assert.ok(PROVIDER_QUALITY_MATRIX.length >= 6);
  // Does NOT blindly pick cheapest for hero style-consistent scenes!
  assert.equal(recommendVisualProvider("hero_style_consistent").id, "recraft_v4");
  assert.equal(recommendVisualProvider("saturated_stock_replacement").id, "flux_1");
  assert.equal(recommendVisualProvider("opening_or_climax_motion", { allowPaidVideo: true }).id, "runway_gen");
  assert.equal(recommendVisualProvider("real_world_context").id, "pexels_stock");
});

test("Cadencia narrativa y control creativo preventivo pre-gasto", () => {
  const flat = [{ type: "context", narration: "La galaxia tiene estrellas. El sol es una estrella amarilla. La Tierra orbita el sol." }];
  assert.equal(countNarrativeCuriosityEvents(flat), 0);

  const spam = [{ type: "context", narration: "Algo pasó??? De verdad??? Qué raro???" }];
  assert.ok(countNarrativeCuriosityEvents(spam) <= 2, "anti-interrogatorio: tope por beat");

  const prompt = buildEntertainmentNarrativeGuidance("¿Estamos solos?", 30);
  assert.ok(prompt.includes("1 a 2 por minuto"));
  assert.ok(prompt.includes("evita interrogatorios"));

  const bad = evaluatePreSpendCreativeGate({
    durationMinutes: 10,
    beats: [{ type: "context", narration: "Texto descriptivo plano sin giros ni preguntas." }],
    plannedVisuals: [
      { sceneId: "s1", chapterId: "c1", canonicalAssetKey: "a", conceptText: "radio telescope dish", mediaType: "video" },
      { sceneId: "s2", chapterId: "c1", canonicalAssetKey: "a", conceptText: "radio telescope dish", mediaType: "video" },
    ],
    availableAssetCount: 1,
    projectedCostUsd: 20,
    budgetCeilingUsd: 15,
    scriptApproved: true,
  });
  assert.equal(bad.allowed, false);
  assert.equal(bad.verdict, "BLOCK_PRE_SPEND");
  assert.ok(bad.blockers.length >= 5);
  assert.ok(bad.correctionsSuggested.length >= 3);
});
