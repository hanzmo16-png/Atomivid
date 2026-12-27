import assert from "node:assert/strict";
import test from "node:test";
import { buildEntertainmentNarrativeGuidance } from "./entertainment-mode";
import {
  auditVisualUniquenessPlan,
  canonicalVisualIdentity,
  countNarrativeCuriosityEvents,
  diversifyStockQueries,
  evaluatePreSpendCreativeGate,
  type PlannedVisualSlot,
} from "./visual-uniqueness-guard";

test("Fase 15 unicidad visual: ignora crop/zoom/speed como recursos nuevos y detecta repeticiones consecutivas", () => {
  assert.equal(
    canonicalVisualIdentity("pexels-video-12345_zoom?w=1920&crop=1"),
    canonicalVisualIdentity("pexels-video-12345_slow?speed=0.8"),
  );

  const dupPlan: PlannedVisualSlot[] = [
    { sceneId: "s1", chapterId: "c1", canonicalAssetKey: "asset-a", mediaType: "video" },
    { sceneId: "s2", chapterId: "c1", canonicalAssetKey: "asset-a_zoom?crop=1", mediaType: "video" },
    { sceneId: "s3", chapterId: "c2", canonicalAssetKey: "asset-a", mediaType: "video" },
    { sceneId: "s4", chapterId: "c2", canonicalAssetKey: "asset-b", mediaType: "image" },
  ];
  const audit = auditVisualUniquenessPlan(dupPlan);
  assert.equal(audit.uniqueAssets, 2);
  assert.equal(audit.uniqueRatio, 0.5);
  assert.equal(audit.targetMet85, false);
  assert.equal(audit.consecutiveRepeats.length, 1);
  assert.equal(audit.crossChapterReuses.length, 1);
  assert.ok(audit.blockers.length >= 2);
});

test("Fase 15 unicidad visual: aprueba plan diverso >= 85% y marca stretch 95%", () => {
  const slots: PlannedVisualSlot[] = Array.from({ length: 20 }, (_, i) => ({
    sceneId: `s-${i + 1}`,
    chapterId: `c-${Math.floor(i / 5) + 1}`,
    canonicalAssetKey: `unique-asset-${i + 1}`,
    mediaType: i % 3 === 0 ? "image" : "video",
  }));
  const audit = auditVisualUniquenessPlan(slots);
  assert.equal(audit.uniqueAssets, 20);
  assert.equal(audit.uniqueRatio, 1);
  assert.equal(audit.targetMet85, true);
  assert.equal(audit.stretchMet95, true);
  assert.deepEqual(audit.blockers, []);
});

test("Fase 15 diversificación de consultas: genera variantes de perspectiva y composición", () => {
  const q0 = diversifyStockQueries("deep space nebula", 0, ["observatory"]);
  const q1 = diversifyStockQueries("deep space nebula", 1, ["observatory"]);
  assert.ok(q0.length >= 3);
  assert.notEqual(q0[0], q1[0]);
});

test("Fase 15 cadencia narrativa: cuenta microgiros naturales, evita inflación por signos repetidos", () => {
  const flat = [{ type: "context", narration: "La galaxia tiene estrellas. El sol es una estrella amarilla. La Tierra orbita el sol." }];
  assert.equal(countNarrativeCuriosityEvents(flat), 0);

  const spam = [{ type: "context", narration: "Algo pasó??? De verdad??? Qué raro???" }];
  assert.ok(countNarrativeCuriosityEvents(spam) <= 2, "anti-interrogatorio: tope por beat");

  const rich = [
    { type: "hook", narration: "Durante décadas escuchamos el espacio profundo buscando una respuesta. Pero lo que encontramos fue un silencio absoluto." },
    { type: "twist", narration: "Sin embargo, en 1977 una señal rompió ese silencio durante 72 segundos. ¿Fue un error técnico o algo más?" },
    { type: "insight", narration: "En realidad, los astrónomos revisaron cada dato hasta que apareció un patrón inesperado." },
  ];
  assert.ok(countNarrativeCuriosityEvents(rich) >= 4);

  const prompt = buildEntertainmentNarrativeGuidance("¿Estamos solos?", 30);
  assert.ok(prompt.includes("1 a 2 por minuto"));
  assert.ok(prompt.includes("evita interrogatorios"));
});

test("Fase 15 control creativo preventivo: bloquea antes de gastar si falla unicidad o curiosidad", () => {
  const bad = evaluatePreSpendCreativeGate({
    durationMinutes: 10,
    beats: [{ type: "context", narration: "Texto descriptivo plano sin giros ni preguntas." }],
    plannedVisuals: [
      { sceneId: "s1", chapterId: "c1", canonicalAssetKey: "a", mediaType: "video" },
      { sceneId: "s2", chapterId: "c1", canonicalAssetKey: "a", mediaType: "video" },
    ],
    availableAssetCount: 1,
    projectedCostUsd: 20,
    budgetCeilingUsd: 15,
    scriptApproved: true,
  });
  assert.equal(bad.allowed, false);
  assert.equal(bad.verdict, "BLOCK_PRE_SPEND");
  assert.ok(bad.blockers.length >= 4);
  assert.ok(bad.correctionsSuggested.length >= 2);
});
