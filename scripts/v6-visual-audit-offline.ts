/**
 * ATOMIVID — Auditoría visual offline (USD 0.00, solo lectura, cero llamadas pagadas).
 *
 * Modos:
 * 1) `--manifest <ruta.json>`: audita un manifest real exportado localmente.
 * 2) Sin `--manifest`: ejecuta un benchmark representativo SINTÉTICO de 289 escenas
 *    modelado con la unicidad real de Fase 5 (55.2%) y alta saturación de radiotelescopios,
 *    para comparar el motor anterior frente al nuevo control de conceptos específicos.
 *    (Se etiqueta explícitamente como `SYNTHETIC_REPRESENTATIVE_BENCHMARK`, nunca como dato real.)
 */
import { readFileSync } from "node:fs";
import {
  auditVisualUniquenessPlan,
  DocumentConceptTracker,
  diversifyStockQueries,
  extractVisualConcepts,
  PROVIDER_QUALITY_MATRIX,
  type PlannedVisualSlot,
  type VisualModality,
} from "../src/lib/video/long-form/visual-uniqueness-guard.ts";

type ManifestScene = {
  id?: string;
  shotId?: string;
  beatId?: string;
  visualIntent?: string;
  description?: string;
  assetRef?: string;
  assetId?: string;
  sourceId?: string;
  narration?: string;
  mediaType?: "video" | "image";
  modality?: VisualModality;
};

function buildRepresentativeBenchmark(): PlannedVisualSlot[] {
  const diversePool: Array<{ conceptText: string; modality: VisualModality; narration: string }> = [
    { conceptText: "hydrothermal vents deep ocean floor microbial ecosystem", modality: "cinematic_footage", narration: "En las fosas oceánicas la vida prospera sin luz solar." },
    { conceptText: "atacama desert salt flats dramatic twilight aerial", modality: "cinematic_footage", narration: "Los desiertos extremos de la Tierra imitan otros mundos." },
    { conceptText: "cleanroom physics laboratory optical bench laser", modality: "cinematic_footage", narration: "Los instrumentos de precisión detectan variaciones diminutas." },
    { conceptText: "polar ice core drilling antarctica expedition", modality: "documentary_archive", narration: "Bajo kilómetros de hielo existen lagos sellados hace millones de años." },
    { conceptText: "archival astronomical star chart brass compass", modality: "documentary_archive", narration: "Los primeros catálogos estelares revelaron un cosmos más vasto." },
    { conceptText: "extremophile bacteria cellular microscopic detail", modality: "ai_recreation", narration: "Microorganismos capaces de sobrevivir a radiación extrema." },
    { conceptText: "volcanic sulfur crater magma glowing fissures", modality: "cinematic_footage", narration: "La química volcánica pudo encender los primeros metabolismos." },
    { conceptText: "exoplanet transit light curve diagram scientific", modality: "infographic_diagram", narration: "Cuando un planeta cruza frente a su estrella, el brillo cae levemente." },
  ];

  const slots: PlannedVisualSlot[] = [];
  // 289 scenes matching Fase 5 count: 160 unique (~55.4%) and heavy radio telescope/observatory spam.
  const total = 289;
  for (let i = 0; i < total; i++) {
    const ch = `beat-${Math.floor(i / 15) + 1}`;
    const isUnique = i < 160;
    const assetKey = isUnique ? `asset-${i + 1}` : `asset-${(i % 129) + 1}`;
    const isAntennaSpam = i % 5 === 0 || (i >= 40 && i < 52); // ~64 radio telescope hits
    const isObservatorySpam = i % 9 === 0 && !isAntennaSpam;
    const isGalaxySpam = i % 11 === 0 && !isAntennaSpam && !isObservatorySpam;

    let conceptText = diversePool[i % diversePool.length].conceptText;
    let modality: VisualModality = diversePool[i % diversePool.length].modality;
    let narration = diversePool[i % diversePool.length].narration;

    if (isAntennaSpam) {
      conceptText = "large radio telescope parabolic dish antenna array under twilight sky";
      modality = "cinematic_footage";
      narration = i === 42
        ? "En 1977, un radiotelescopio captó una señal anómala de 72 segundos."
        : "Durante décadas escuchamos el silencio cósmico buscando respuestas.";
    } else if (isObservatorySpam) {
      conceptText = "white observatory dome hilltop night sky";
      modality = "cinematic_footage";
      narration = "La pregunta sobre nuestra soledad sigue abierta.";
    } else if (isGalaxySpam) {
      conceptText = "glowing spiral galaxy deep space milky way core";
      modality = "ai_recreation";
      narration = "Cientos de miles de millones de estrellas llenan la noche.";
    }

    slots.push({
      sceneId: `shot-${i + 1}`,
      chapterId: ch,
      canonicalAssetKey: assetKey,
      conceptText,
      query: conceptText,
      narration,
      mediaType: i % 4 === 0 ? "image" : "video",
      modality,
    });
  }
  return slots;
}

function loadFromManifest(path: string): PlannedVisualSlot[] {
  const raw = JSON.parse(readFileSync(path, "utf8")) as { scenes?: ManifestScene[]; shots?: ManifestScene[] };
  const list = raw.scenes ?? raw.shots ?? [];
  return list.map((s, i) => ({
    sceneId: s.shotId ?? s.id ?? `shot-${i + 1}`,
    chapterId: s.beatId ?? `beat-${Math.floor(i / 15) + 1}`,
    canonicalAssetKey: s.assetRef ?? s.sourceId ?? s.assetId ?? `unknown-${i + 1}`,
    conceptText: [s.visualIntent, s.description].filter(Boolean).join(" "),
    query: s.visualIntent ?? s.description ?? "",
    narration: s.narration ?? "",
    mediaType: s.mediaType ?? "video",
    modality: s.modality,
  }));
}

function simulateNewGuards(slots: PlannedVisualSlot[]) {
  const tracker = new DocumentConceptTracker({ totalPlannedScenes: slots.length });
  let blockedConsecutive = 0;
  let blockedQuota = 0;
  let waivedByNarration = 0;
  const replacementsNeeded: string[] = [];

  for (let i = 0; i < slots.length; i++) {
    const s = slots[i];
    const check = tracker.checkCandidate(s.conceptText ?? s.query, s.narration);
    if (!check.allowed) {
      if (check.reason === "CONCEPT_CONSECUTIVE") blockedConsecutive += 1;
      if (check.reason === "CONCEPT_QUOTA_EXCEEDED") blockedQuota += 1;
      replacementsNeeded.push(s.sceneId);
      // Simulate picking a non-cliché diversified alternative.
      const diversified = diversifyStockQueries("extreme earth analog laboratory landscape", i);
      tracker.record({ sceneId: s.sceneId, text: diversified[0], modality: "ai_recreation" });
    } else {
      waivedByNarration += check.waivedByNarration.length;
      tracker.record({ sceneId: s.sceneId, text: s.conceptText ?? s.query, modality: s.modality });
    }
  }

  return {
    limitPerConcept: tracker.limitPerConcept,
    blockedConsecutive,
    blockedQuota,
    waivedByNarration,
    totalBlocked: replacementsNeeded.length,
    postGuardReport: tracker.report(),
  };
}

function main() {
  const argIdx = process.argv.indexOf("--manifest");
  const manifestPath = argIdx >= 0 ? process.argv[argIdx + 1] : undefined;
  const source = manifestPath ? `REAL_MANIFEST:${manifestPath}` : "SYNTHETIC_REPRESENTATIVE_BENCHMARK";
  const slots = manifestPath ? loadFromManifest(manifestPath) : buildRepresentativeBenchmark();

  const before = auditVisualUniquenessPlan(slots);
  const sim = simulateNewGuards(slots);

  const sampleAntennaCount = slots.filter((s) => extractVisualConcepts(s.conceptText).includes("radio_telescope_dish")).length;
  const fluxReplaceUsd = Math.round(sim.totalBlocked * 0.025 * 100) / 100;
  const recraftReplaceUsd = Math.round(sim.totalBlocked * 0.04 * 100) / 100;

  console.log(JSON.stringify({
    auditMode: source,
    budgetSpentUsd: 0,
    totalScenes: before.totalScenes,
    before: {
      uniqueAssets: before.uniqueAssets,
      uniqueRatioPct: Number((before.uniqueRatio * 100).toFixed(1)),
      targetMet90: before.targetMet90,
      stretchMet95: before.stretchMet95,
      radioTelescopeDishScenes: sampleAntennaCount,
      consecutiveAssetRepeats: before.consecutiveRepeats.length,
      consecutiveConceptRepeats: before.conceptReport.consecutiveConceptRepeats.length,
      conceptQuotaViolations: before.conceptReport.quotaViolations.length,
      topConcepts: before.conceptReport.topConcepts.slice(0, 5),
      blockers: before.blockers,
    },
    afterGuardSimulation: {
      limitPerConcept: sim.limitPerConcept,
      blockedConsecutiveConcept: sim.blockedConsecutive,
      blockedQuotaExceeded: sim.blockedQuota,
      waivedByLiteralNarration: sim.waivedByNarration,
      totalScenesRedirected: sim.totalBlocked,
      postGuardTopConcepts: sim.postGuardReport.topConcepts.slice(0, 5),
      postGuardConsecutiveConceptRepeats: sim.postGuardReport.consecutiveConceptRepeats.length,
      postGuardQuotaViolations: sim.postGuardReport.quotaViolations.length,
    },
    projectedReplacementCostIfAllAi: {
      ifFluxUsd: fluxReplaceUsd,
      ifRecraftUsd: recraftReplaceUsd,
      providersCompared: PROVIDER_QUALITY_MATRIX.map((p) => ({
        id: p.id,
        unitCostUsd: p.unitCostUsd,
        photorealism: p.photorealism,
        styleConsistency: p.styleConsistency,
      })),
    },
  }, null, 2));
}

main();
