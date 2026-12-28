import assert from "node:assert/strict";
import test from "node:test";
import {
  auditReelStoryboard,
  buildPilotBudgetBreakdown,
  buildVerticalCinematicPrompt,
  directCinematicShot,
  evaluateUltraQualityCertificate,
  REELS_VERTICAL_SPEC,
  type QualityDimensionInput,
  type QualityDimensionName,
} from "./cinematic-ultra-quality";
import { DocumentConceptTracker } from "./long-form/visual-uniqueness-guard";

const ALL_PASS_DIMS: Record<QualityDimensionName, QualityDimensionInput> = {
  technical: { passed: true, score: 96, evidence: "1920x1080@30, 0 black, 0 freeze" },
  photographic: { passed: true, score: 92, evidence: "35mm natural lighting, zero plastic CGI" },
  narrativeRelevance: { passed: true, score: 93, evidence: "aligned to narration claims" },
  visualDiversity: { passed: true, score: 95, evidence: "95.0% unique, 0 consecutive repeats" },
  editing: { passed: true, score: 91, evidence: "justified transitions and pacing" },
  audio: { passed: true, score: 94, evidence: "Perfil D, -15.5 LUFS, 20.2 dB separation" },
  retentionPotential: { passed: true, score: 90, evidence: "1.4 curiosity events/min" },
  profitability: { passed: true, score: 92, evidence: "USD 12.10 <= USD 15.00 ceiling" },
};

test("DP Cinematography: rota encuadre, lente y luz, y separa recreación IA de evidencia documental", () => {
  const s0 = directCinematicShot({
    format: "long_form_16_9",
    sceneIndex: 0,
    viewerMustUnderstand: "Silencio en el espacio profundo",
    targetEmotion: "mystery",
    preferredModality: "cinematic_footage",
    isOpeningHook: true,
  });
  assert.equal(s0.modality, "generative_video");
  assert.equal(s0.recreationDisclosureRequired, true);
  assert.equal(s0.provenanceLabel, "artistic_recreation");

  const s1 = directCinematicShot({
    format: "long_form_16_9",
    sceneIndex: 1,
    viewerMustUnderstand: "Curva de tránsito exoplanetario",
    targetEmotion: "revelation",
    preferredModality: "cinematic_footage",
    requiresNumericClarity: true,
    previous: s0,
  });
  assert.equal(s1.modality, "infographic_diagram");
  assert.equal(s1.provenanceLabel, "editorial_graphic");
  assert.equal(s1.recreationDisclosureRequired, false);
  assert.notEqual(s1.framing, s0.framing);
  assert.notEqual(s1.lens, s0.lens);
  assert.notEqual(s1.lighting, s0.lighting);

  const s2 = directCinematicShot({
    format: "long_form_16_9",
    sceneIndex: 2,
    viewerMustUnderstand: "Registro histórico original de 1977",
    targetEmotion: "wonder",
    preferredModality: "ai_recreation",
    hasVerifiedArchive: true,
    previous: s1,
  });
  assert.equal(s2.modality, "documentary_archive");
  assert.equal(s2.provenanceLabel, "verified_documentary");
  assert.equal(s2.recreationDisclosureRequired, false);
});

test("Reels vertical 9:16: zonas seguras, prompt cinematográfico y preflight anti-repetición", () => {
  assert.equal(REELS_VERTICAL_SPEC.width, 1080);
  assert.equal(REELS_VERTICAL_SPEC.height, 1920);
  assert.ok(REELS_VERTICAL_SPEC.safeZonesPx.bottomCaptionAndUiInset >= 300);

  const prompt = buildVerticalCinematicPrompt({
    subject: "deep hydrothermal vent glowing under dark ocean",
    emotion: "tension",
    isOpeningHook: true,
    avoidObjects: ["radio telescope dishes"],
    previous: { framing: "vertical macro detail" },
  });
  assert.ok(prompt.includes("vertical 9:16 photorealistic cinematography"));
  assert.ok(prompt.includes("uncluttered lower third for captions"));
  assert.ok(prompt.includes("radio telescope dishes"));

  // Adversarial: repetitive Reel storyboard MUST be blocked before spending!
  const bad = auditReelStoryboard([
    { id: "r1", durationSec: 3, assetKey: "a1", visualConcept: "radio_telescope_dish", narration: "¿Y si la señal ya llegó?", hasSafeZoneFraming: true },
    { id: "r2", durationSec: 3, assetKey: "a1", visualConcept: "radio_telescope_dish", narration: "Nadie respondió.", hasSafeZoneFraming: false },
    { id: "r3", durationSec: 6.5, assetKey: "a2", visualConcept: "ocean_abyss", narration: "", hasSafeZoneFraming: true },
  ]);
  assert.equal(bad.ok, false);
  assert.ok(bad.blockers.length >= 3);
  assert.ok(bad.pacingWarnings.length >= 1);

  const good = auditReelStoryboard([
    { id: "r1", durationSec: 2.0, assetKey: "k1", visualConcept: "deep_ocean_vent", narration: "Bajo 4 kilómetros de agua algo desafía la física.", hasSafeZoneFraming: true },
    { id: "r2", durationSec: 3.5, assetKey: "k2", visualConcept: "ice_core_drill", narration: "Bajo la Antártida existe un lago sellado millones de años.", hasSafeZoneFraming: true },
    { id: "r3", durationSec: 3.2, assetKey: "k3", visualConcept: "lab_laser_optic", narration: "Y lo que hallaron cambia dónde buscamos vida.", hasSafeZoneFraming: true },
  ]);
  assert.equal(good.ok, true);
  assert.equal(good.uniqueAssetRatio, 1);
});

test("Certificación comercial 8D: rechaza video técnicamente perfecto si falla diversidad o no tiene evidencia real", () => {
  // Technically perfect MP4, but 55.2% visual uniqueness -> MUST reject!
  const repRejected = evaluateUltraQualityCertificate({
    product: "long_form_16_9",
    evidenceBasis: "measured_audiovisual",
    dimensions: {
      ...ALL_PASS_DIMS,
      visualDiversity: { passed: false, score: 55, evidence: "55.2% unique, heavy radio telescope repetition" },
    },
    uniqueAssetRatio: 0.552,
    actualOrProjectedCostUsd: 12.1,
    budgetCeilingUsd: 15.0,
    costConfirmedUsd: 6.24,
    costEstimatedUsd: 5.86,
  });
  assert.equal(repRejected.verdict, "REJECTED_QUALITY");
  assert.ok(repRejected.failedDimensions.includes("visualDiversity"));

  // Even with all 8 passing, synthetic/preflight evidence NEVER becomes COMMERCIAL_CERTIFIED!
  const provisional = evaluateUltraQualityCertificate({
    product: "long_form_16_9",
    evidenceBasis: "preflight_estimate",
    dimensions: ALL_PASS_DIMS,
    uniqueAssetRatio: 0.95,
    actualOrProjectedCostUsd: 12.1,
    budgetCeilingUsd: 15.0,
    costConfirmedUsd: 6.24,
    costEstimatedUsd: 5.86,
  });
  assert.equal(provisional.verdict, "PROVISIONAL_UNVERIFIED");

  const certified = evaluateUltraQualityCertificate({
    product: "long_form_16_9",
    evidenceBasis: "measured_audiovisual",
    dimensions: ALL_PASS_DIMS,
    uniqueAssetRatio: 0.95,
    actualOrProjectedCostUsd: 12.1,
    budgetCeilingUsd: 15.0,
    costConfirmedUsd: 6.24,
    costEstimatedUsd: 5.86,
  });
  assert.equal(certified.verdict, "COMMERCIAL_CERTIFIED");
});

test("Memoria visual persistente: recuperación/reintento conserva cuotas y contexto de cámara", () => {
  const t1 = new DocumentConceptTracker({ totalPlannedScenes: 30, maxConceptShare: 0.06, minQuotaPerConcept: 2 });
  t1.record({ sceneId: "s1", text: "radio telescope dish", framing: "wide aerial", lighting: "blue hour", modality: "cinematic_footage" });
  t1.record({ sceneId: "s2", text: "hydrothermal vents" });
  t1.record({ sceneId: "s3", text: "parabolic dish" });

  const snap = t1.exportSnapshot();
  const restored = DocumentConceptTracker.fromSnapshot(JSON.parse(JSON.stringify(snap)));
  assert.equal(restored.limitPerConcept, t1.limitPerConcept);
  // Quota is STILL saturated after worker restart / JSON round-trip!
  const blocked = restored.checkCandidate("antenna array", "El espacio es silencioso.");
  assert.equal(blocked.allowed, false);
  assert.equal(restored.getLastCameraContext().framing, "wide aerial");
  assert.equal(restored.getLastCameraContext().lighting, "blue hour");
});

test("Presupuestos piloto separan tarifas confirmadas de estimaciones variables", () => {
  const lf = buildPilotBudgetBreakdown("long_form_30m");
  assert.equal(lf.confirmedVisualUsd, 6.24);
  assert.ok(lf.totalEstimatedUsd <= lf.targetCeilingUsd);

  const reel = buildPilotBudgetBreakdown("reel_30s");
  assert.equal(reel.confirmedVisualUsd, 0.285);
  assert.ok(reel.totalEstimatedUsd <= reel.targetCeilingUsd);
});
