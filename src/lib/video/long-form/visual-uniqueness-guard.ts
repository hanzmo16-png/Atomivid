/**
 * ATOMIVID Fase 15 — Motor de Unicidad Visual (>= 85% mínimo, 95% deseable)
 * y Control Creativo Preventivo Pre-Gasto.
 *
 * Corrige la causa raíz del rechazo creativo de Fase 5 (unicidad visual 55.2%):
 * - NO trata un recorte, zoom o cambio de velocidad del mismo recurso como imagen nueva:
 *   la identidad se mide por `canonicalAssetKey` (sourceId / SHA-256 / base object path).
 * - Detecta repeticiones consecutivas y colisiones entre capítulos.
 * - Genera consultas diversificadas de stock (perspectiva, encuadre, composición, ambiente)
 *   para evitar agotar el mismo lote de resultados.
 * - Evalúa ANTES de iniciar gastos audiovisuales fuertes: guion, cadencia de curiosidad
 *   (1–2 estímulos/min), unicidad visual, disponibilidad de recursos y presupuesto proyectado.
 */
export const MIN_VISUAL_UNIQUENESS_RATIO = 0.85;
export const TARGET_VISUAL_UNIQUENESS_RATIO = 0.95;
export const MIN_CURIOSITY_EVENTS_PER_MINUTE = 1.0;
export const MAX_CURIOSITY_EVENTS_PER_MINUTE = 2.0;

export type PlannedVisualSlot = {
  sceneId: string;
  chapterId: string;
  /** Identidad canónica del recurso subyacente (URL base / sourceId / SHA-256). Ignora crop/zoom/speed. */
  canonicalAssetKey: string;
  /** Hash perceptual opcional (dHash hex) para detectar duplicados visuales entre archivos distintos. */
  dhash?: string | null;
  /** Consulta semántica original usada para buscar el recurso. */
  query?: string;
  /** Tipo de medio planeado. */
  mediaType: "video" | "image";
};

export type VisualUniquenessAudit = {
  totalScenes: number;
  uniqueAssets: number;
  uniqueRatio: number;
  targetMet85: boolean;
  stretchMet95: boolean;
  consecutiveRepeats: Array<{ prevSceneId: string; sceneId: string; assetKey: string }>;
  crossChapterReuses: Array<{ firstChapterId: string; repeatChapterId: string; sceneId: string; assetKey: string }>;
  perceptualNearDuplicates: Array<{ aSceneId: string; bSceneId: string; distance: number }>;
  blockers: string[];
};

const PERSPECTIVE_MODIFIERS = [
  "aerial wide establishing shot",
  "macro close-up detail",
  "slow atmospheric tracking shot",
  "low-angle dramatic perspective",
  "high-contrast silhouette lighting",
  "deep depth-of-field environment",
] as const;

/** Normaliza la clave canónica ignorando query params de recorte/zoom/velocidad. */
export function canonicalVisualIdentity(rawKey: string): string {
  const trimmed = rawKey.trim();
  if (!trimmed) return "";
  const noQuery = trimmed.split("?")[0].split("#")[0];
  return noQuery.replace(/_(crop|zoom|slow|fast|flip|rev)\b/gi, "").toLowerCase();
}

/** Distancia de Hamming entre dos hashes hexadecimales (dHash). */
export function hexHammingDistance(a: string, b: string): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 64;
  let dist = 0;
  for (let i = 0; i < len; i++) {
    const na = parseInt(a[i], 16);
    const nb = parseInt(b[i], 16);
    if (Number.isNaN(na) || Number.isNaN(nb)) continue;
    let x = na ^ nb;
    while (x > 0) {
      dist += x & 1;
      x >>= 1;
    }
  }
  return dist;
}

/**
 * Diversifica consultas semánticas de stock evitando repetir la misma búsqueda en escenas
 * distintas (una de las causas raíz de colisión al 55.2% de unicidad en Fase 5).
 */
export function diversifyStockQueries(baseQuery: string, variantIndex: number, extraHints: string[] = []): string[] {
  const clean = baseQuery.replace(/\s+/g, " ").trim();
  if (!clean) return [];
  const mod = PERSPECTIVE_MODIFIERS[Math.abs(variantIndex) % PERSPECTIVE_MODIFIERS.length];
  const altMod = PERSPECTIVE_MODIFIERS[(Math.abs(variantIndex) + 2) % PERSPECTIVE_MODIFIERS.length];
  const candidates = [
    `${clean} ${mod}`,
    `${clean} ${altMod}`,
    ...extraHints.map((h) => `${clean} ${h.trim()}`),
    clean,
  ];
  return [...new Set(candidates.map((q) => q.replace(/\s+/g, " ").trim()).filter(Boolean))];
}

/**
 * Audita la unicidad visual real de un plan completo de escenas (pre-render o post-selección).
 */
export function auditVisualUniquenessPlan(
  slots: readonly PlannedVisualSlot[],
  opts?: { maxPerceptualDistance?: number },
): VisualUniquenessAudit {
  const maxDist = opts?.maxPerceptualDistance ?? 6;
  const seenKeyChapter = new Map<string, string>();
  const seenDhash: Array<{ sceneId: string; dhash: string }> = [];
  const consecutiveRepeats: VisualUniquenessAudit["consecutiveRepeats"] = [];
  const crossChapterReuses: VisualUniquenessAudit["crossChapterReuses"] = [];
  const perceptualNearDuplicates: VisualUniquenessAudit["perceptualNearDuplicates"] = [];

  let prevKey = "";
  let prevSceneId = "";

  for (const s of slots) {
    const key = canonicalVisualIdentity(s.canonicalAssetKey);
    if (prevKey && key === prevKey) {
      consecutiveRepeats.push({ prevSceneId, sceneId: s.sceneId, assetKey: key });
    }
    const firstChapter = seenKeyChapter.get(key);
    if (firstChapter !== undefined) {
      if (firstChapter !== s.chapterId) {
        crossChapterReuses.push({ firstChapterId: firstChapter, repeatChapterId: s.chapterId, sceneId: s.sceneId, assetKey: key });
      }
    } else {
      seenKeyChapter.set(key, s.chapterId);
    }

    if (s.dhash && s.dhash.length >= 8) {
      for (const prev of seenDhash) {
        const d = hexHammingDistance(prev.dhash, s.dhash);
        if (d <= maxDist) {
          perceptualNearDuplicates.push({ aSceneId: prev.sceneId, bSceneId: s.sceneId, distance: d });
          break;
        }
      }
      seenDhash.push({ sceneId: s.sceneId, dhash: s.dhash });
    }

    prevKey = key;
    prevSceneId = s.sceneId;
  }

  const totalScenes = slots.length;
  const uniqueAssets = seenKeyChapter.size;
  const uniqueRatio = totalScenes > 0 ? Math.round((uniqueAssets / totalScenes) * 10000) / 10000 : 1;
  const targetMet85 = uniqueRatio >= MIN_VISUAL_UNIQUENESS_RATIO;
  const stretchMet95 = uniqueRatio >= TARGET_VISUAL_UNIQUENESS_RATIO;

  const blockers: string[] = [];
  if (!targetMet85) {
    blockers.push(`Unicidad visual insuficiente (${(uniqueRatio * 100).toFixed(1)}% < 85% mínimo).`);
  }
  if (consecutiveRepeats.length > 0) {
    blockers.push(`${consecutiveRepeats.length} repeticiones visuales consecutivas detectadas.`);
  }
  if (perceptualNearDuplicates.length > Math.max(2, Math.floor(totalScenes * 0.05))) {
    blockers.push(`${perceptualNearDuplicates.length} casi-duplicados perceptuales detectados.`);
  }

  return {
    totalScenes,
    uniqueAssets,
    uniqueRatio,
    targetMet85,
    stretchMet95,
    consecutiveRepeats,
    crossChapterReuses,
    perceptualNearDuplicates,
    blockers,
  };
}

/**
 * Estima la cadencia de curiosidad natural de un guion (microgiros, preguntas abiertas,
 * anticipaciones y revelaciones progresivas) evitando falsos positivos por signos repetidos.
 */
export function countNarrativeCuriosityEvents(
  beats: ReadonlyArray<{ type?: string; narration: string }>,
): number {
  let total = 0;
  const curiosityCueRe = /\b(pero|sin embargo|lo extraño|el problema|la pregunta|nadie esperaba|hasta que|en realidad|lo inquietante|qué ocurre|qué pasaría|por qué|cómo es posible|but|however|strangely|the catch|nobody expected|until|in reality|what if|why does|how could)\b/i;
  for (const b of beats) {
    const isStructuralTurn = b.type === "hook" || b.type === "twist" || b.type === "insight" || b.type === "payoff" || b.type === "open_loop";
    if (isStructuralTurn) total += 1;
    // Split sentences so spam like "???" only counts once, while genuine distinct curiosity shifts count.
    const sentences = b.narration.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);
    let questionCount = 0;
    let shiftCount = 0;
    for (const sent of sentences) {
      if (/[¿?]/.test(sent) && questionCount < 2) {
        questionCount += 1;
      } else if (curiosityCueRe.test(sent) && shiftCount < 2) {
        shiftCount += 1;
      }
    }
    // Cap per beat to prevent interrogatory spam from artificially inflating the score.
    total += Math.min(2, questionCount + (shiftCount > 0 ? 1 : 0));
  }
  return total;
}

export type PreSpendCreativeGateInput = {
  durationMinutes: number;
  beats: ReadonlyArray<{ type?: string; narration: string }>;
  plannedVisuals: readonly PlannedVisualSlot[];
  availableAssetCount: number;
  projectedCostUsd: number;
  budgetCeilingUsd: number;
  scriptApproved: boolean;
};

export type PreSpendCreativeGateResult = {
  allowed: boolean;
  verdict: "GO_PRE_SPEND" | "BLOCK_PRE_SPEND";
  curiosityEventsPerMinute: number;
  visualAudit: VisualUniquenessAudit;
  blockers: string[];
  correctionsSuggested: string[];
};

/**
 * Bloque 4 — Control Creativo Preventivo ANTES de iniciar gastos audiovisuales costosos.
 */
export function evaluatePreSpendCreativeGate(
  input: PreSpendCreativeGateInput,
): PreSpendCreativeGateResult {
  const blockers: string[] = [];
  const correctionsSuggested: string[] = [];
  const durMin = Math.max(0.5, input.durationMinutes);

  if (!input.scriptApproved) {
    blockers.push("Guion pendiente de validación editorial.");
  }

  const curiosityEvents = countNarrativeCuriosityEvents(input.beats);
  const curiosityEventsPerMinute = Math.round((curiosityEvents / durMin) * 100) / 100;
  if (curiosityEventsPerMinute < MIN_CURIOSITY_EVENTS_PER_MINUTE) {
    blockers.push(`Cadencia de curiosidad baja (${curiosityEventsPerMinute}/min < ${MIN_CURIOSITY_EVENTS_PER_MINUTE}/min objetivo).`);
    correctionsSuggested.push("Enriquecer beats intermedios con revelaciones progresivas, microgiros y preguntas abiertas naturales (sin interrogatorio).");
  }

  const visualAudit = auditVisualUniquenessPlan(input.plannedVisuals);
  blockers.push(...visualAudit.blockers);
  if (!visualAudit.targetMet85) {
    correctionsSuggested.push("Diversificar consultas de stock con diversifyStockQueries() y asignar clips distintos por capítulo antes de renderizar.");
  }
  if (visualAudit.consecutiveRepeats.length > 0) {
    correctionsSuggested.push("Sustituir repeticiones consecutivas con el siguiente candidato único disponible.");
  }

  if (input.availableAssetCount < Math.ceil(input.plannedVisuals.length * MIN_VISUAL_UNIQUENESS_RATIO)) {
    blockers.push(
      `Disponibilidad insuficiente de recursos únicos (${input.availableAssetCount} < ${Math.ceil(input.plannedVisuals.length * MIN_VISUAL_UNIQUENESS_RATIO)} requeridos para 85%).`,
    );
    correctionsSuggested.push("Ampliar pool de stock/imágenes antes de iniciar la producción pagada.");
  }

  if (input.projectedCostUsd > input.budgetCeilingUsd) {
    blockers.push(`Presupuesto proyectado excede el techo (USD ${input.projectedCostUsd.toFixed(2)} > USD ${input.budgetCeilingUsd.toFixed(2)}).`);
  }

  const allowed = blockers.length === 0;
  return {
    allowed,
    verdict: allowed ? "GO_PRE_SPEND" : "BLOCK_PRE_SPEND",
    curiosityEventsPerMinute,
    visualAudit,
    blockers,
    correctionsSuggested,
  };
}
