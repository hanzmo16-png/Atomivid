/**
 * Informe visual PREVIO al render (calidad visual M1): qué se va a ver en
 * cada escena, contra qué narración, de dónde viene, cuántos recursos son
 * únicos, qué se repite, qué quedó incierto y qué falta.
 *
 * Honestidad del informe:
 * - "keyword_match" = coincidencia LÉXICA entre la intención y el texto del
 *   proveedor; nunca se presenta como validación semántica de la imagen.
 * - Registros anteriores a v3 no traen identidad de contenido: sin
 *   `identityOverrides` (p. ej. hashes calculados por la auditoría) el
 *   informe NO puede detectar sus duplicados y lo declara en `limitations`.
 */
import type { AssetIdentity } from "./asset-identity";
import { perceptualDistance } from "./asset-identity";
import type { ShotExecution } from "./shot-executor";
import type { Shot, ShotType } from "./types";
import { cinematicQa, directCinematic, type CinematicDecision, type CinematicQa } from "./cinematic-director";
import { usesVisualIdentity } from "./production-plan-types";
import { personSubstitute } from "./stock-selection";
import type { CreativeCommercialGateResult } from "./entertainment-mode";

export const OPENING_WINDOW_SECONDS = 60;

export type VisualReportScene = {
  shotId: string;
  beatId: string;
  startSec: number;
  endSec: number;
  durationSec: number;
  narrationFragment: string | null;
  intent: { description: string; subject?: string; place?: string; era?: string; anchoredBy?: string; reuseIndex?: number };
  plannedType: ShotType;
  executedType: ShotType;
  display: "video" | "image" | "card";
  provenance: "archival_documentary" | "stock_illustrative" | "ai_recreation" | "text_card" | "unknown";
  provider?: string;
  license?: string;
  pageUrl?: string;
  author?: string;
  assetRef?: string;
  relevance: "keyword_match" | "unverified" | "generated_from_intent" | "card" | "unknown";
  matchedTerms?: string[];
  candidateDescription?: string;
  reusedFromPreviousAttempt: boolean;
  cardTitle?: string;
  gap?: string;
  deviation?: string;
};

export type RepeatedAsset = {
  shots: string[];
  matchedBy: string[];
  /** Justificación editorial explícita; ausente = repetición NO intencional. */
  justification?: string;
  /** Evidencia forense del agrupamiento perceptual (algoritmo, distancia máxima, umbral y aviso de baja entropía). */
  perceptualAudit?: {
    algorithm: "dhash256" | "dhash64_legacy" | "mixed";
    maxDistance: number;
    threshold: number;
    lowEntropyWarning: boolean;
  };
};

export type VisualReportVisionSummary = {
  evaluated: number;
  recommended: number;
  rejected: number;
  needsHuman: number;
  unverified: number;
  providerUnavailable: number;
  budgetExceeded: number;
  disabled: number;
  cacheHits: number;
  totalCostUsd: number;
  autoApproved: false;
};

export type VisualReport = {
  version: 1;
  requestId: string;
  planVersion: number;
  pipeline: "anchored_v1" | "legacy";
  generatedAtIso: string;
  scenes: VisualReportScene[];
  summary: {
    scenes: number;
    uniqueAssets: number;
    mediaScenes: number;
    repeatedAssets: RepeatedAsset[];
    coverageSeconds: { video: number; image: number; card: number };
    uncertainScenes: string[];
    gaps: { shotId: string; reason: string }[];
    titleCards: string[];
    openingWindow: { seconds: number; scenes: number; repeatedScenes: string[]; titleCards: string[]; uncertainScenes: string[]; gaps: string[] };
    /** Resumen agregado de validación visual multimodal (presente solo si algún shot registró traza). */
    visionReview?: VisualReportVisionSummary;
    /** Distingue con precisión datos medidos en ejecución frente a escenas evaluadas solo léxicamente. */
    measurementBasis: {
      timing: "executed_shots";
      visionEvaluatedShots: number;
      lexicalOnlyShots: number;
      cardShots: number;
    };
  };
  limitations: string[];
  /** Solo planes v4: decisión del Cinematic Director por escena y su QA (mide; nunca cambia un recurso ni gasta). */
  cinematic?: { scenes: (CinematicDecision & { shotId: string })[]; qa: CinematicQa };
  /** Modo entretenimiento V6: dictamen creativo/comercial separado del PASS técnico. */
  creativeGate?: CreativeCommercialGateResult;
};

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Agrupa escenas repetidas:
 * 1. Claves EXACTAS (sourceId, canonicalUrl, sha256, objeto): unión-búsqueda transitiva exacta.
 * 2. Hash perceptual: agrupamiento por **enlace completo** (complete-linkage). Una escena solo
 *    se agrega a un grupo perceptual si coincide dentro del umbral con TODOS los miembros ya
 *    presentes — evitando encadenamientos transitivos falsos (A~B, B~C, pero A≁C) típicos de
 *    imágenes espaciales o de estilo compartido (p. ej. Recraft).
 */
function groupRepeats(entries: { shotId: string; identity?: AssetIdentity; assetRef?: string }[]): RepeatedAsset[] {
  const parent = entries.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const reasons = new Map<number, Set<string>>();
  const union = (a: number, b: number, why: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
    const root = find(a);
    const set = reasons.get(root) ?? new Set<string>();
    set.add(why);
    for (const r of reasons.get(rb) ?? []) set.add(r);
    reasons.set(root, set);
  };
  const byKey = new Map<string, number>();
  entries.forEach((e, i) => {
    const keys: [string, string | undefined][] = [
      ["sourceId", e.identity?.sourceId ? `${e.identity.provider ?? ""}:${e.identity.sourceId}` : undefined],
      ["canonicalUrl", e.identity?.canonicalUrl],
      ["sha256", e.identity?.sha256],
      ["objeto", e.assetRef],
    ];
    for (const [name, value] of keys) {
      if (!value) continue;
      const k = `${name}=${value}`;
      const prev = byKey.get(k);
      if (prev === undefined) byKey.set(k, i);
      else union(prev, i, name);
    }
  });

  type PerceptualCluster = { members: number[]; algos: Set<"dhash256" | "dhash64_legacy">; maxDist: number; threshold: number; lowEntropy: boolean };
  const clusters: PerceptualCluster[] = [];

  for (let i = 0; i < entries.length; i++) {
    const idA = entries[i].identity;
    if (!idA || (!idA.dhash && !idA.dhash256)) continue;
    let placed = false;
    for (const cl of clusters) {
      // Already connected via exact identity key.
      if (cl.members.some((m) => find(m) === find(i))) {
        cl.members.push(i);
        placed = true;
        break;
      }
      // Complete-linkage check: must match EVERY existing member within threshold!
      const infos = cl.members.map((m) => (entries[m].identity ? perceptualDistance(idA, entries[m].identity!) : null));
      if (infos.length > 0 && infos.every((info) => info !== null && info.isDuplicate)) {
        for (const info of infos) {
          if (!info) continue;
          cl.algos.add(info.algorithm);
          cl.maxDist = Math.max(cl.maxDist, info.distance);
          cl.threshold = Math.max(cl.threshold, info.threshold);
          if (info.lowEntropy) cl.lowEntropy = true;
        }
        cl.members.push(i);
        placed = true;
        break;
      }
    }
    if (!placed) {
      clusters.push({ members: [i], algos: new Set(), maxDist: 0, threshold: 0, lowEntropy: false });
    }
  }

  const auditByRoot = new Map<number, RepeatedAsset["perceptualAudit"]>();
  for (const cl of clusters) {
    if (cl.members.length < 2 || cl.algos.size === 0) continue;
    const first = cl.members[0];
    for (let k = 1; k < cl.members.length; k++) {
      if (find(first) !== find(cl.members[k])) {
        union(first, cl.members[k], "hash perceptual");
      }
    }
    const root = find(first);
    const algo = cl.algos.size === 1 ? [...cl.algos][0] : "mixed";
    const prevAudit = auditByRoot.get(root);
    auditByRoot.set(root, {
      algorithm: prevAudit && prevAudit.algorithm !== algo ? "mixed" : algo,
      maxDistance: Math.max(prevAudit?.maxDistance ?? 0, cl.maxDist),
      threshold: Math.max(prevAudit?.threshold ?? 0, cl.threshold),
      lowEntropyWarning: Boolean(prevAudit?.lowEntropyWarning || cl.lowEntropy),
    });
  }

  const groups = new Map<number, string[]>();
  entries.forEach((e, i) => {
    const r = find(i);
    groups.set(r, [...(groups.get(r) ?? []), e.shotId]);
  });
  return [...groups.entries()]
    .filter(([, shots]) => shots.length > 1)
    .map(([root, shots]) => {
      const perceptualAudit = auditByRoot.get(root);
      return {
        shots,
        matchedBy: [...(reasons.get(root) ?? [])],
        ...(perceptualAudit ? { perceptualAudit } : {}),
      };
    });
}

export function buildVisualReport(input: {
  requestId: string;
  planVersion: number;
  topic: string;
  shots: Shot[];
  executions: ShotExecution[];
  /** Identidad calculada fuera del pipeline (auditoría de registros anteriores a v3). */
  identityOverrides?: Map<string, AssetIdentity>;
  /** Ruta del objeto por escena cuando la ejecución no la trae (registros anteriores a v3). */
  objectPaths?: Map<string, string>;
  openingWindowSec?: number;
  /** Modo entretenimiento V6: dictamen creativo/comercial calculado con métricas reales. */
  creativeGate?: CreativeCommercialGateResult;
  now?: () => number;
}): VisualReport {
  const pipeline = input.planVersion >= 3 ? "anchored_v1" : "legacy";
  const topicNorm = input.topic.trim().toLowerCase();
  const scenes: VisualReportScene[] = input.shots.map((shot, i) => {
    const ex = input.executions[i];
    const meta = ex?.assetMeta;
    const isCard = ex?.asset.kind === "graphic";
    const display: VisualReportScene["display"] = isCard ? "card" : ex?.asset.kind === "media" && ex.asset.mediaType === "video" ? "video" : "image";
    const cardTitle = isCard && ex.asset.kind === "graphic" && "title" in ex.asset.graphic ? ex.asset.graphic.title : undefined;
    const provenance: VisualReportScene["provenance"] = isCard
      ? "text_card"
      : (meta?.provenance?.kind ??
        (ex?.executedType === "generated_placeholder" || ex?.executedType === "ai_video"
          ? "ai_recreation"
          : ex?.executedType === "stock_video" || ex?.executedType === "ken_burns_image" || ex?.executedType === "stock_image"
            ? "stock_illustrative"
            : "unknown"));
    const relevance: VisualReportScene["relevance"] = isCard ? "card" : (meta?.selection?.relevance ?? "unknown");
    return {
      shotId: shot.id,
      beatId: shot.beatId,
      startSec: shot.startSec,
      endSec: shot.endSec,
      durationSec: shot.durationSec,
      narrationFragment: shot.narrationFragment ?? null,
      intent: {
        description: shot.visualIntent,
        subject: shot.anchoredVisual?.subject,
        place: shot.anchoredVisual?.place,
        era: shot.anchoredVisual?.era,
        anchoredBy: shot.intentAnchor?.anchoredBy,
        reuseIndex: shot.intentAnchor?.reuseIndex,
      },
      plannedType: shot.type,
      executedType: ex?.executedType ?? shot.type,
      display,
      provenance,
      provider: meta?.provenance?.provider ?? (isCard ? "deterministic" : ex?.providerUsed),
      license: meta?.provenance?.license,
      pageUrl: meta?.provenance?.pageUrl,
      author: meta?.provenance?.author,
      assetRef: meta?.objectPath ?? input.objectPaths?.get(shot.id),
      relevance,
      matchedTerms: meta?.selection?.matchedTerms,
      candidateDescription: meta?.selection?.candidateDescription,
      reusedFromPreviousAttempt: ex?.reused ?? false,
      cardTitle,
      gap: meta?.gap?.reason,
      deviation: ex?.deviation?.reason,
    };
  });

  const media = scenes.filter((s) => s.display !== "card");
  const repeatedAssets = groupRepeats(
    media.map((s) => ({
      shotId: s.shotId,
      identity: input.identityOverrides?.get(s.shotId) ?? input.executions[input.shots.findIndex((x) => x.id === s.shotId)]?.assetMeta?.identity,
      assetRef: s.assetRef,
    })),
  );
  // Reutilización VERIFICADA (v4): justificada solo si cada repetición la registró el selector con el mismo motivo.
  const reuseOf = new Map(input.shots.map((s, i) => [s.id, input.executions[i]?.assetMeta?.selection?.reuse?.justification]));
  for (const g of repeatedAssets) {
    const reasons = g.shots.slice(1).map((id) => reuseOf.get(id));
    if (reasons.every(Boolean) && new Set(reasons).size === 1) g.justification = reasons[0];
  }
  const repeatedExtra = repeatedAssets.reduce((sum, g) => sum + g.shots.length - 1, 0);
  const coverage = { video: 0, image: 0, card: 0 };
  for (const s of scenes) coverage[s.display] += s.durationSec;
  const titleCards = scenes.filter((s) => s.cardTitle && s.cardTitle.trim().toLowerCase() === topicNorm).map((s) => s.shotId);
  const uncertainScenes = scenes.filter((s) => s.relevance === "unverified" || s.relevance === "unknown").map((s) => s.shotId);
  const gaps = scenes.filter((s) => s.gap).map((s) => ({ shotId: s.shotId, reason: s.gap as string }));
  const windowSec = input.openingWindowSec ?? OPENING_WINDOW_SECONDS;
  const opening = scenes.filter((s) => s.startSec < windowSec);
  const openingIds = new Set(opening.map((s) => s.shotId));
  const repeatedInOpening = repeatedAssets.flatMap((g) => {
    const inside = g.shots.filter((id) => openingIds.has(id));
    return inside.length > 1 ? inside.slice(1) : [];
  });

  // Rollup de revisión visual multimodal (Cinematic V6): distingue píxeles revisados de texto léxico.
  let visionSummary: VisualReportVisionSummary | undefined;
  const visionTraces = input.executions.map((ex) => ex?.assetMeta?.selection?.visionReview).filter((v): v is NonNullable<typeof v> => Boolean(v));
  if (visionTraces.length > 0) {
    visionSummary = {
      evaluated: 0,
      recommended: 0,
      rejected: 0,
      needsHuman: 0,
      unverified: 0,
      providerUnavailable: 0,
      budgetExceeded: 0,
      disabled: 0,
      cacheHits: 0,
      totalCostUsd: 0,
      autoApproved: false,
    };
    for (const v of visionTraces) {
      if (v.cacheHit) visionSummary.cacheHits += 1;
      visionSummary.totalCostUsd += v.costUsd ?? 0;
      switch (v.status) {
        case "RECOMMEND_APPROVE_HUMAN_REQUIRED": visionSummary.evaluated += 1; visionSummary.recommended += 1; break;
        case "REJECT_AND_REPLACE": visionSummary.evaluated += 1; visionSummary.rejected += 1; break;
        case "NEEDS_HUMAN_REVIEW": visionSummary.evaluated += 1; visionSummary.needsHuman += 1; break;
        case "UNVERIFIED": visionSummary.evaluated += 1; visionSummary.unverified += 1; break;
        case "PROVIDER_UNAVAILABLE": visionSummary.providerUnavailable += 1; break;
        case "BUDGET_EXCEEDED": visionSummary.budgetExceeded += 1; break;
        case "DISABLED": visionSummary.disabled += 1; break;
      }
    }
    visionSummary.totalCostUsd = Number(visionSummary.totalCostUsd.toFixed(6));
  }

  const limitations = [
    visionSummary && visionSummary.evaluated > 0
      ? `Revisión visual multimodal ejecutada en ${visionSummary.evaluated} escena(s) (aprobación automática desactivada: requiere confirmación humana); el resto se valida únicamente por coincidencia léxica y metadatos.`
      : "La pertinencia es léxica (intención vs. texto del proveedor): no se analiza el contenido visual de la imagen.",
    "El hash perceptual es de imagen completa (y de un solo fotograma en video): no detecta recortes fuertes, espejados ni el mismo sujeto desde otro ángulo.",
  ];
  if (pipeline === "legacy" && !input.identityOverrides) {
    limitations.push("Plan anterior a v3: los registros no traen identidad de contenido; los duplicados de contenido NO se pueden detectar sin la auditoría de hashes.");
  }

  const cinematic = usesVisualIdentity({ version: input.planVersion }) ? cinematicSection(input.shots, input.executions, scenes) : undefined;

  return {
    version: 1,
    requestId: input.requestId,
    planVersion: input.planVersion,
    pipeline,
    generatedAtIso: new Date((input.now ?? Date.now)()).toISOString(),
    ...(cinematic ? { cinematic } : {}),
    ...(input.creativeGate ? { creativeGate: input.creativeGate } : {}),
    scenes,
    summary: {
      scenes: scenes.length,
      uniqueAssets: media.length - repeatedExtra,
      mediaScenes: media.length,
      repeatedAssets,
      coverageSeconds: { video: round2(coverage.video), image: round2(coverage.image), card: round2(coverage.card) },
      uncertainScenes,
      gaps,
      titleCards,
      openingWindow: {
        seconds: windowSec,
        scenes: opening.length,
        repeatedScenes: repeatedInOpening,
        titleCards: titleCards.filter((id) => openingIds.has(id)),
        uncertainScenes: uncertainScenes.filter((id) => openingIds.has(id)),
        gaps: gaps.filter((g) => openingIds.has(g.shotId)).map((g) => g.shotId),
      },
      ...(visionSummary ? { visionReview: visionSummary } : {}),
      measurementBasis: {
        timing: "executed_shots",
        visionEvaluatedShots: visionSummary?.evaluated ?? 0,
        lexicalOnlyShots: Math.max(0, media.length - (visionSummary?.evaluated ?? 0)),
        cardShots: scenes.length - media.length,
      },
    },
    limitations,
  };
}

/** Decisión del Director (la misma que dirige el render) y QA cinematográfico de cada escena. */
function cinematicSection(shots: Shot[], executions: ShotExecution[], scenes: VisualReportScene[]): NonNullable<VisualReport["cinematic"]> {
  const decisions = directCinematic(
    shots.map((shot, i) => {
      const ex = executions[i];
      const meta = ex?.assetMeta;
      return {
        startSec: shot.startSec,
        endSec: shot.endSec,
        durationSec: shot.durationSec,
        executedType: ex?.executedType ?? shot.type,
        kind: ex?.asset.kind === "graphic" ? "graphic" : ex?.asset.kind === "media" && ex.asset.mediaType === "video" ? "video" : "image",
        provenance: meta?.provenance?.kind,
        visual: shot.anchoredVisual,
        entityLink: meta?.selection?.entityLink,
        evidenceLink: meta?.selection?.evidenceLink,
        reused: !!meta?.selection?.reuse,
        gap: !!meta?.gap,
        ...(meta?.provenance?.kind === "archival_documentary" && meta.provenance.regions?.length && meta.provenance.sourceWidth && meta.provenance.sourceHeight
          ? { documentRegions: meta.provenance.regions, sourceSize: { width: meta.provenance.sourceWidth, height: meta.provenance.sourceHeight } }
          : {}),
      };
    }),
  );
  const qa = cinematicQa(
    decisions.map((d, i) => ({
      ...d,
      shotId: scenes[i].shotId,
      startSec: scenes[i].startSec,
      endSec: scenes[i].endSec,
      durationSec: scenes[i].durationSec,
      executedType: scenes[i].executedType,
      display: scenes[i].display,
      relevance: scenes[i].relevance,
      classificationGap: shots[i].anchoredVisual?.classificationGap,
      gap: !!scenes[i].gap,
      // Recomprobación sobre el recurso FINAL: el selector ya lo excluye; si llegara, la entrega se bloquea.
      substitutesPerson: !!(shots[i].anchoredVisual && scenes[i].display !== "card" && personSubstitute(shots[i].anchoredVisual!, scenes[i].candidateDescription)),
    })),
  );
  return { scenes: decisions.map((d, i) => ({ shotId: scenes[i].shotId, ...d })), qa };
}

export class LongFormVisualQualityError extends Error {
  constructor(readonly problems: string[]) {
    super(`El control visual previo al render no pasó: ${problems.join("; ")}. Los recursos ya obtenidos quedan guardados; un reintento no los vuelve a pagar.`);
    this.name = "LongFormVisualQualityError";
  }
}

/**
 * Control previo al render (solo planes v3): ninguna repetición de recurso
 * sin justificación y ninguna tarjeta que repita el título. Las carencias
 * no fallan aquí (las limitan el guard de tarjetas y la puerta «Material pendiente» de produce.ts), pero
 * quedan en el informe.
 */
export function assertVisualQuality(report: VisualReport): void {
  if (report.pipeline !== "anchored_v1") return;
  const problems: string[] = [];
  const unjustified = report.summary.repeatedAssets.filter((g) => !g.justification);
  if (unjustified.length > 0) problems.push(`${unjustified.length} recurso(s) repetido(s) sin justificación (${unjustified.map((g) => g.shots.join("=")).join(", ")})`);
  if (report.summary.titleCards.length > 0) problems.push(`${report.summary.titleCards.length} tarjeta(s) que repiten el título`);
  // v4: puerta de entrega con la política CONGELADA (DELIVERY_POLICY). Si el sistema sabe que un visual es
  // narrativamente falso, no se renderiza. Movimiento, variedad y ritmo son diagnóstico.
  for (const f of report.cinematic?.qa.findings ?? []) if (f.severity === "BLOCK") problems.push(`${f.code}: ${f.detail} (${f.shots.join(", ")})`);
  if (problems.length > 0) throw new LongFormVisualQualityError(problems);
}

/**
 * Recalcula repeticiones con identidades calculadas FUERA del pipeline
 * (auditoría de registros anteriores a v3: SHA-256/dHash de los objetos
 * descargados). No toca escenas, solo el resumen.
 */
export function applyIdentities(report: VisualReport, identities: Map<string, AssetIdentity>): VisualReport {
  const media = report.scenes.filter((s) => s.display !== "card");
  const repeatedAssets = groupRepeats(media.map((s) => ({ shotId: s.shotId, identity: identities.get(s.shotId), assetRef: s.assetRef })));
  const repeatedExtra = repeatedAssets.reduce((sum, g) => sum + g.shots.length - 1, 0);
  const openingIds = new Set(report.scenes.filter((s) => s.startSec < report.summary.openingWindow.seconds).map((s) => s.shotId));
  return {
    ...report,
    summary: {
      ...report.summary,
      uniqueAssets: media.length - repeatedExtra,
      repeatedAssets,
      openingWindow: {
        ...report.summary.openingWindow,
        repeatedScenes: repeatedAssets.flatMap((g) => {
          const inside = g.shots.filter((id) => openingIds.has(id));
          return inside.length > 1 ? inside.slice(1) : [];
        }),
      },
    },
    limitations: report.limitations.filter((l) => !l.includes("anterior a v3")).concat(
      "Identidades de contenido calculadas por la auditoría (SHA-256 + dHash de los objetos guardados); sin id del proveedor en registros anteriores a v3.",
    ),
  };
}
