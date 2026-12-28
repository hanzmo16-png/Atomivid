/**
 * ATOMIVID Fase 15+ — Motor de Unicidad Visual (>= 90% mínimo, 95% objetivo),
 * Control de Conceptos Específicos (anti-cliché), Memoria Negativa Dinámica
 * y Control Creativo Preventivo Pre-Gasto.
 *
 * Corrige la causa raíz confirmada por la auditoría y la evaluación de Hans:
 * - NO trata un recorte, zoom o cambio de velocidad del mismo recurso como imagen nueva:
 *   la identidad se mide por `canonicalAssetKey` (sourceId / SHA-256 / base object path).
 * - NO bloquea familias visuales amplias (p. ej. "ciencia" o "espacio"): aplica cuotas
 *   estrictas a CONCEPTOS/OBJETOS ESPECÍFICOS repetidos (p. ej. `radio_telescope_dish`,
 *   `observatory_dome`, `spiral_galaxy`), con dispensa explícita cuando la narración
 *   nombra literalmente ese objeto.
 * - Detecta repeticiones consecutivas de archivo Y de concepto específico, colisiones
 *   entre capítulos y monotonía de modalidad visual.
 * - Genera consultas diversificadas de stock (perspectiva, encuadre, composición, ambiente)
 *   para evitar agotar el mismo lote de resultados.
 * - Compara proveedores por calidad, consistencia y costo (nunca elige automáticamente el más barato).
 */
export const MIN_VISUAL_UNIQUENESS_RATIO = 0.90;
export const TARGET_VISUAL_UNIQUENESS_RATIO = 0.95;
export const MIN_CURIOSITY_EVENTS_PER_MINUTE = 1.0;
export const MAX_CURIOSITY_EVENTS_PER_MINUTE = 2.0;
export const DEFAULT_MAX_SPECIFIC_CONCEPT_SHARE = 0.06;

export type VisualModality =
  | "cinematic_footage"
  | "ai_recreation"
  | "documentary_archive"
  | "infographic_diagram";

export type PlannedVisualSlot = {
  sceneId: string;
  chapterId: string;
  /** Identidad canónica del recurso subyacente (URL base / sourceId / SHA-256). Ignora crop/zoom/speed. */
  canonicalAssetKey: string;
  /** Hash perceptual opcional (dHash hex) para detectar duplicados visuales entre archivos distintos. */
  dhash?: string | null;
  /** Consulta semántica original usada para buscar el recurso. */
  query?: string;
  /** Descripción visual / texto del candidato para extraer conceptos específicos. */
  conceptText?: string;
  /** Fragmento de narración de la escena (habilita dispensa literal). */
  narration?: string;
  /** Tipo de medio planeado. */
  mediaType: "video" | "image";
  /** Modalidad visual para verificar alternancia artística. */
  modality?: VisualModality;
};

export type ConceptQuotaViolation = {
  sceneId: string;
  concept: string;
  reason: "CONCEPT_CONSECUTIVE" | "CONCEPT_QUOTA_EXCEEDED";
  count: number;
  limit: number;
};

export type VisualConceptReport = {
  totalTrackedScenes: number;
  distinctConcepts: number;
  maxConceptCount: number;
  topConcepts: Array<{ concept: string; count: number; share: number }>;
  consecutiveConceptRepeats: Array<{ prevSceneId: string; sceneId: string; concept: string }>;
  quotaViolations: ConceptQuotaViolation[];
};

export type VisualUniquenessAudit = {
  totalScenes: number;
  uniqueAssets: number;
  uniqueRatio: number;
  targetMet90: boolean;
  /** @deprecated Alias retrocompatible; usa `targetMet90`. */
  targetMet85: boolean;
  stretchMet95: boolean;
  consecutiveRepeats: Array<{ prevSceneId: string; sceneId: string; assetKey: string }>;
  crossChapterReuses: Array<{ firstChapterId: string; repeatChapterId: string; sceneId: string; assetKey: string }>;
  perceptualNearDuplicates: Array<{ aSceneId: string; bSceneId: string; distance: number }>;
  conceptReport: VisualConceptReport;
  modalityCounts: Partial<Record<VisualModality, number>>;
  blockers: string[];
};

const PERSPECTIVE_MODIFIERS = [
  "aerial wide establishing shot",
  "macro close-up detail",
  "slow atmospheric tracking shot",
  "low-angle dramatic perspective",
  "high-contrast silhouette lighting",
  "deep depth-of-field environment",
  "side-lit foreground depth",
  "over-the-shoulder environmental frame",
] as const;

/**
 * Taxonomía de CONCEPTOS/OBJETOS ESPECÍFICOS (nunca familias amplias como "space" o "science").
 * Así el motor frena el spam de antenas/radiotelescopios sin penalizar la variedad temática.
 */
export const VISUAL_CONCEPT_PATTERNS: ReadonlyArray<{ id: string; pattern: RegExp; avoidTerms: string }> = [
  {
    id: "radio_telescope_dish",
    pattern: /\b(?:radio ?telescopes?|radiotelescopios?|parabolic dish(?:es)?|satellite dish(?:es)?|antenna arrays?|radio dishes?|antenas?(?: parab[oó]licas?)?|vla array|arecibo|fast telescope)\b/i,
    avoidTerms: "radio telescope dishes, parabolic antennas, antenna arrays",
  },
  {
    id: "observatory_dome",
    pattern: /\b(?:observatory domes?|telescope domes?|c[uú]pulas? de observatorio|astronomical observatory|observatorio astron[oó]mico)\b/i,
    avoidTerms: "observatory domes on hilltops",
  },
  {
    id: "spiral_galaxy",
    pattern: /\b(?:spiral galax(?:y|ies)|milky way core|v[ií]a l[aá]ctea|andromeda galaxy|galaxias? espirales?)\b/i,
    avoidTerms: "generic spiral galaxy renders",
  },
  {
    id: "nebula_cloud",
    pattern: /\b(?:nebulae?|nebulosas?|cosmic dust cloud|stellar nursery)\b/i,
    avoidTerms: "saturated purple nebula clouds",
  },
  {
    id: "astronaut_helmet",
    pattern: /\b(?:astronaut helmets?|spacewalk|eva suit|casco de astronauta|cosmonaut)\b/i,
    avoidTerms: "astronaut helmet close-ups",
  },
  {
    id: "planet_globe",
    pattern: /\b(?:exoplanets?|planet globe|spinning planet|alien planet|planeta extrasolar)\b/i,
    avoidTerms: "floating CGI planet globes",
  },
  {
    id: "black_hole_disk",
    pattern: /\b(?:black holes?|event horizon|accretion disk|agujeros? negros?|horizonte de sucesos)\b/i,
    avoidTerms: "glowing orange accretion disk black holes",
  },
  {
    id: "radar_screen",
    pattern: /\b(?:radar screens?|sonar displays?|oscilloscopes?|waveform monitors?|pantallas? de radar|osciloscopios?)\b/i,
    avoidTerms: "glowing green radar screens and oscilloscopes",
  },
  {
    id: "earth_from_orbit",
    pattern: /\b(?:earth from space|earth from orbit|blue marble|tierra desde el espacio|tierra desde [oó]rbita)\b/i,
    avoidTerms: "generic Earth-from-orbit horizons",
  },
  {
    id: "rocket_launch",
    pattern: /\b(?:rocket launch(?:es)?|liftoff|launchpad|despegue de cohete)\b/i,
    avoidTerms: "rocket launch exhaust plumes",
  },
  {
    id: "mars_surface",
    pattern: /\b(?:mars surface|martian desert|red planet|mars rover|superficie de marte|desierto marciano)\b/i,
    avoidTerms: "repetitive red Martian desert rocks",
  },
  {
    id: "server_rack",
    pattern: /\b(?:server racks?|data centers?|blinking servers?|centros? de datos|servidores)\b/i,
    avoidTerms: "dark corridors with blinking server racks",
  },
  {
    id: "microscope_slide",
    pattern: /\b(?:microscopes?|petri dish(?:es)?|microscopios?|placas? de petri)\b/i,
    avoidTerms: "generic microscope close-ups",
  },
  {
    id: "dna_helix",
    pattern: /\b(?:dna helix|double helix|h[eé]lice de adn)\b/i,
    avoidTerms: "glowing 3D DNA double helix graphics",
  },
  {
    id: "starfield_night",
    pattern: /\b(?:empty starfield|night sky stars|milky way night sky|campo de estrellas)\b/i,
    avoidTerms: "empty static starfields",
  },
  {
    id: "satellite_orbit",
    pattern: /\b(?:orbiting satellite|space probe|sat[eé]lite en [oó]rbita|sonda espacial)\b/i,
    avoidTerms: "lone metallic satellites in orbit",
  },
  {
    id: "ancient_pyramid",
    pattern: /\b(?:pyramids? of giza|egyptian pyramid|maya pyramid|pir[aá]mides?)\b/i,
    avoidTerms: "generic wide shots of pyramids at sunset",
  },
  {
    id: "stone_ruins",
    pattern: /\b(?:stone ruins?|ancient temple ruins?|ruinas? de piedra|ruinas? antiguas?)\b/i,
    avoidTerms: "repetitive aerial stone ruins",
  },
  {
    id: "glowing_brain",
    pattern: /\b(?:glowing brain|neural network graphic|digital brain|cerebro iluminado|red neuronal 3d)\b/i,
    avoidTerms: "glowing blue digital brain graphics",
  },
  {
    id: "hooded_hacker",
    pattern: /\b(?:hooded hacker|hacker silhouette|matrix code|código verde|hacker con capucha)\b/i,
    avoidTerms: "hooded hacker silhouettes and falling green code",
  },
  {
    id: "clock_gears",
    pattern: /\b(?:clockwork gears?|pocket watch|antique clock|engranajes? de reloj|reloj antiguo)\b/i,
    avoidTerms: "cliché spinning clockwork gears",
  },
  {
    id: "foggy_forest",
    pattern: /\b(?:foggy forest|misty pines?|bosque brumoso|bosque con niebla)\b/i,
    avoidTerms: "repetitive foggy pine forest shots",
  },
  {
    id: "city_skyline_night",
    pattern: /\b(?:city skyline night|neon cityscape|timelapse city|horizonte urbano nocturno)\b/i,
    avoidTerms: "generic night city skyline timelapses",
  },
  {
    id: "desert_dunes",
    pattern: /\b(?:sand dunes?|sahara dunes?|dunas? de arena)\b/i,
    avoidTerms: "empty golden desert sand dunes",
  },
];

const CONCEPT_BY_ID = new Map(VISUAL_CONCEPT_PATTERNS.map((c) => [c.id, c]));

/** Extrae conceptos/objetos específicos presentes en una descripción, consulta o metadata de stock. */
export function extractVisualConcepts(text: string | undefined | null): string[] {
  if (!text || !text.trim()) return [];
  const hits: string[] = [];
  for (const entry of VISUAL_CONCEPT_PATTERNS) {
    if (entry.pattern.test(text)) hits.push(entry.id);
  }
  return hits;
}

/** True si la narración de esa escena nombra literalmente el concepto (dispensa para precisión editorial). */
export function narrationExplicitlyNamesConcept(narration: string | undefined | null, conceptId: string): boolean {
  if (!narration || !narration.trim()) return false;
  const entry = CONCEPT_BY_ID.get(conceptId);
  return entry ? entry.pattern.test(narration) : false;
}

export type ConceptCheckResult =
  | { allowed: true; concepts: string[]; waivedByNarration: string[] }
  | {
      allowed: false;
      reason: "CONCEPT_CONSECUTIVE" | "CONCEPT_QUOTA_EXCEEDED";
      concept: string;
      count: number;
      limit: number;
      message: string;
    };

export type DocumentConceptTrackerOptions = {
  /** Total estimado o real de escenas del documental (sirve para escalar las cuotas). */
  totalPlannedScenes?: number;
  /** Porcentaje máximo de escenas que puede ocupar un mismo concepto específico (default 6%). */
  maxConceptShare?: number;
  /** Tope absoluto mínimo por concepto (permite al menos 2 apariciones separadas en videos largos). */
  minQuotaPerConcept?: number;
};

/**
 * Memoria global de conceptos/objetos específicos y continuidad fotográfica de un documental.
 * Nunca limita familias amplias ("espacio", "ciencia"); únicamente frena objetos específicos saturados.
 */
export class DocumentConceptTracker {
  readonly limitPerConcept: number;
  private readonly counts = new Map<string, number>();
  private readonly lastConcepts = new Set<string>();
  private lastSceneId = "";
  private totalRecorded = 0;
  private lastFraming?: string;
  private lastLighting?: string;
  private lastTimeOfDay?: string;
  private lastModality?: VisualModality;
  private readonly consecutiveRepeats: VisualConceptReport["consecutiveConceptRepeats"] = [];
  private readonly quotaViolations: ConceptQuotaViolation[] = [];

  constructor(opts: DocumentConceptTrackerOptions = {}) {
    const total = Math.max(10, opts.totalPlannedScenes ?? 120);
    const share = opts.maxConceptShare ?? DEFAULT_MAX_SPECIFIC_CONCEPT_SHARE;
    const minQuota = opts.minQuotaPerConcept ?? 2;
    this.limitPerConcept = Math.max(minQuota, Math.ceil(total * share));
  }

  checkCandidate(
    candidateText: string | undefined | null,
    narrationText?: string | null,
  ): ConceptCheckResult {
    const concepts = extractVisualConcepts(candidateText);
    const waivedByNarration: string[] = [];

    for (const concept of concepts) {
      const count = this.counts.get(concept) ?? 0;
      const literallyNamed = narrationExplicitlyNamesConcept(narrationText, concept);
      if (this.lastConcepts.has(concept)) {
        if (literallyNamed) {
          waivedByNarration.push(concept);
          continue;
        }
        return {
          allowed: false,
          reason: "CONCEPT_CONSECUTIVE",
          concept,
          count,
          limit: this.limitPerConcept,
          message: `repetición consecutiva del concepto específico "${concept}"`,
        };
      }
      if (count >= this.limitPerConcept) {
        if (literallyNamed && count < this.limitPerConcept + 3) {
          waivedByNarration.push(concept);
          continue;
        }
        return {
          allowed: false,
          reason: "CONCEPT_QUOTA_EXCEEDED",
          concept,
          count,
          limit: this.limitPerConcept,
          message: `concepto específico "${concept}" saturado (${count}/${this.limitPerConcept})`,
        };
      }
    }

    return { allowed: true, concepts, waivedByNarration };
  }

  record(input: {
    sceneId: string;
    text: string | undefined | null;
    framing?: string;
    lighting?: string;
    timeOfDay?: string;
    modality?: VisualModality;
  }): string[] {
    const concepts = extractVisualConcepts(input.text);
    this.totalRecorded += 1;

    for (const concept of concepts) {
      const nextCount = (this.counts.get(concept) ?? 0) + 1;
      if (this.lastConcepts.has(concept) && this.lastSceneId && this.lastSceneId !== input.sceneId) {
        this.consecutiveRepeats.push({ prevSceneId: this.lastSceneId, sceneId: input.sceneId, concept });
        this.quotaViolations.push({
          sceneId: input.sceneId,
          concept,
          reason: "CONCEPT_CONSECUTIVE",
          count: nextCount,
          limit: this.limitPerConcept,
        });
      } else if (nextCount > this.limitPerConcept) {
        this.quotaViolations.push({
          sceneId: input.sceneId,
          concept,
          reason: "CONCEPT_QUOTA_EXCEEDED",
          count: nextCount,
          limit: this.limitPerConcept,
        });
      }
      this.counts.set(concept, nextCount);
    }

    this.lastConcepts.clear();
    for (const c of concepts) this.lastConcepts.add(c);
    this.lastSceneId = input.sceneId;
    if (input.framing) this.lastFraming = input.framing;
    if (input.lighting) this.lastLighting = input.lighting;
    if (input.timeOfDay) this.lastTimeOfDay = input.timeOfDay;
    if (input.modality) this.lastModality = input.modality;
    return concepts;
  }

  getLastCameraContext(): { framing?: string; lighting?: string; timeOfDay?: string; modality?: VisualModality } {
    return {
      framing: this.lastFraming,
      lighting: this.lastLighting,
      timeOfDay: this.lastTimeOfDay,
      modality: this.lastModality,
    };
  }

  saturatedConcepts(minCount?: number): string[] {
    const threshold = minCount ?? Math.max(2, this.limitPerConcept - 1);
    return [...this.counts.entries()]
      .filter(([, count]) => count >= threshold)
      .sort((a, b) => b[1] - a[1])
      .map(([concept]) => concept);
  }

  /** Términos negativos dinámicos para inyectar en `buildNichePhotographyPrompt()`. */
  avoidPromptTerms(): string[] {
    const avoidIds = new Set([...this.lastConcepts, ...this.saturatedConcepts()]);
    const terms: string[] = [];
    for (const id of avoidIds) {
      const entry = CONCEPT_BY_ID.get(id);
      if (entry) terms.push(entry.avoidTerms);
    }
    return terms;
  }

  /** Serializa el estado completo para persistir entre reintentos/recuperaciones del worker. */
  exportSnapshot(): {
    version: 1;
    limitPerConcept: number;
    counts: Array<[string, number]>;
    lastConcepts: string[];
    lastSceneId: string;
    totalRecorded: number;
    lastFraming?: string;
    lastLighting?: string;
    lastTimeOfDay?: string;
    lastModality?: VisualModality;
    consecutiveRepeats: VisualConceptReport["consecutiveConceptRepeats"];
    quotaViolations: ConceptQuotaViolation[];
  } {
    return {
      version: 1,
      limitPerConcept: this.limitPerConcept,
      counts: [...this.counts.entries()],
      lastConcepts: [...this.lastConcepts],
      lastSceneId: this.lastSceneId,
      totalRecorded: this.totalRecorded,
      ...(this.lastFraming ? { lastFraming: this.lastFraming } : {}),
      ...(this.lastLighting ? { lastLighting: this.lastLighting } : {}),
      ...(this.lastTimeOfDay ? { lastTimeOfDay: this.lastTimeOfDay } : {}),
      ...(this.lastModality ? { lastModality: this.lastModality } : {}),
      consecutiveRepeats: [...this.consecutiveRepeats],
      quotaViolations: [...this.quotaViolations],
    };
  }

  /** Restaura una memoria visual previamente persistida preservando cuotas y continuidad. */
  static fromSnapshot(snapshot: ReturnType<DocumentConceptTracker["exportSnapshot"]>): DocumentConceptTracker {
    const tracker = new DocumentConceptTracker({ totalPlannedScenes: 10, minQuotaPerConcept: snapshot.limitPerConcept });
    for (const [k, v] of snapshot.counts) tracker.counts.set(k, v);
    for (const c of snapshot.lastConcepts) tracker.lastConcepts.add(c);
    tracker.lastSceneId = snapshot.lastSceneId;
    tracker.totalRecorded = snapshot.totalRecorded;
    tracker.lastFraming = snapshot.lastFraming;
    tracker.lastLighting = snapshot.lastLighting;
    tracker.lastTimeOfDay = snapshot.lastTimeOfDay;
    tracker.lastModality = snapshot.lastModality;
    tracker.consecutiveRepeats.push(...snapshot.consecutiveRepeats);
    tracker.quotaViolations.push(...snapshot.quotaViolations);
    return tracker;
  }

  report(): VisualConceptReport {
    const sorted = [...this.counts.entries()].sort((a, b) => b[1] - a[1]);
    const denom = Math.max(1, this.totalRecorded);
    return {
      totalTrackedScenes: this.totalRecorded,
      distinctConcepts: this.counts.size,
      maxConceptCount: sorted[0]?.[1] ?? 0,
      topConcepts: sorted.slice(0, 8).map(([concept, count]) => ({
        concept,
        count,
        share: Math.round((count / denom) * 10000) / 10000,
      })),
      consecutiveConceptRepeats: [...this.consecutiveRepeats],
      quotaViolations: [...this.quotaViolations],
    };
  }
}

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
  const altMod = PERSPECTIVE_MODIFIERS[(Math.abs(variantIndex) + 3) % PERSPECTIVE_MODIFIERS.length];
  const candidates = [
    `${clean} ${mod}`,
    `${clean} ${altMod}`,
    ...extraHints.map((h) => `${clean} ${h.trim()}`),
    clean,
  ];
  return [...new Set(candidates.map((q) => q.replace(/\s+/g, " ").trim()).filter(Boolean))];
}

/**
 * Audita la unicidad visual real y la diversidad de conceptos específicos de un plan completo.
 */
export function auditVisualUniquenessPlan(
  slots: readonly PlannedVisualSlot[],
  opts?: { maxPerceptualDistance?: number; maxConceptShare?: number },
): VisualUniquenessAudit {
  const maxDist = opts?.maxPerceptualDistance ?? 6;
  const seenKeyChapter = new Map<string, string>();
  const seenDhash: Array<{ sceneId: string; dhash: string }> = [];
  const consecutiveRepeats: VisualUniquenessAudit["consecutiveRepeats"] = [];
  const crossChapterReuses: VisualUniquenessAudit["crossChapterReuses"] = [];
  const perceptualNearDuplicates: VisualUniquenessAudit["perceptualNearDuplicates"] = [];
  const modalityCounts: Partial<Record<VisualModality, number>> = {};

  const conceptTracker = new DocumentConceptTracker({
    totalPlannedScenes: Math.max(10, slots.length),
    maxConceptShare: opts?.maxConceptShare ?? DEFAULT_MAX_SPECIFIC_CONCEPT_SHARE,
  });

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

    conceptTracker.record({
      sceneId: s.sceneId,
      text: s.conceptText ?? s.query,
      modality: s.modality,
    });
    if (s.modality) {
      modalityCounts[s.modality] = (modalityCounts[s.modality] ?? 0) + 1;
    }

    prevKey = key;
    prevSceneId = s.sceneId;
  }

  const totalScenes = slots.length;
  const uniqueAssets = seenKeyChapter.size;
  const uniqueRatio = totalScenes > 0 ? Math.round((uniqueAssets / totalScenes) * 10000) / 10000 : 1;
  const targetMet90 = uniqueRatio >= MIN_VISUAL_UNIQUENESS_RATIO;
  const stretchMet95 = uniqueRatio >= TARGET_VISUAL_UNIQUENESS_RATIO;
  const conceptReport = conceptTracker.report();

  const blockers: string[] = [];
  if (!targetMet90) {
    blockers.push(`Unicidad visual insuficiente (${(uniqueRatio * 100).toFixed(1)}% < 90% mínimo; objetivo 95%).`);
  }
  if (consecutiveRepeats.length > 0) {
    blockers.push(`${consecutiveRepeats.length} repeticiones visuales consecutivas detectadas.`);
  }
  if (conceptReport.consecutiveConceptRepeats.length > 0) {
    blockers.push(`${conceptReport.consecutiveConceptRepeats.length} repeticiones consecutivas de concepto específico detectadas.`);
  }
  const quotaOverages = conceptReport.quotaViolations.filter((v) => v.reason === "CONCEPT_QUOTA_EXCEEDED");
  if (quotaOverages.length > 0) {
    const worst = conceptReport.topConcepts[0];
    blockers.push(`Saturación de concepto específico${worst ? ` (${worst.concept}: ${worst.count} escenas, ${(worst.share * 100).toFixed(1)}%)` : ""}: ${quotaOverages.length} excesos de cuota.`);
  }
  if (perceptualNearDuplicates.length > Math.max(2, Math.floor(totalScenes * 0.05))) {
    blockers.push(`${perceptualNearDuplicates.length} casi-duplicados perceptuales detectados.`);
  }

  return {
    totalScenes,
    uniqueAssets,
    uniqueRatio,
    targetMet90,
    targetMet85: targetMet90,
    stretchMet95,
    consecutiveRepeats,
    crossChapterReuses,
    perceptualNearDuplicates,
    conceptReport,
    modalityCounts,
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
 * Control Creativo Preventivo ANTES de iniciar gastos audiovisuales costosos.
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
  if (!visualAudit.targetMet90) {
    correctionsSuggested.push("Diversificar consultas de stock con diversifyStockQueries() y asignar clips distintos por capítulo antes de renderizar (mín. 90%, objetivo 95%).");
  }
  if (visualAudit.consecutiveRepeats.length > 0 || visualAudit.conceptReport.consecutiveConceptRepeats.length > 0) {
    correctionsSuggested.push("Sustituir repeticiones consecutivas de archivo o concepto específico con el siguiente candidato único disponible.");
  }
  if (visualAudit.conceptReport.quotaViolations.some((v) => v.reason === "CONCEPT_QUOTA_EXCEEDED")) {
    correctionsSuggested.push("Reemplazar escenas excedentes del concepto saturado por recreaciones fotográficas contextuales, planos de laboratorio/naturaleza o infografías.");
  }

  const requiredAssets = Math.ceil(input.plannedVisuals.length * MIN_VISUAL_UNIQUENESS_RATIO);
  if (input.availableAssetCount < requiredAssets) {
    blockers.push(
      `Disponibilidad insuficiente de recursos únicos (${input.availableAssetCount} < ${requiredAssets} requeridos para 90%).`,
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

/**
 * Comparativa transparente de proveedores visuales por calidad, consistencia y costo.
 * Regla de diseño: nunca seleccionar automáticamente el proveedor más barato si degrada la escena.
 */
export type VisualProviderProfile = {
  id: "pexels_stock" | "flux_1" | "recraft_v4" | "openai_image" | "runway_gen" | "veo_gen";
  kind: "stock" | "image" | "video";
  unitCostUsd: number;
  photorealism: 1 | 2 | 3 | 4 | 5;
  styleConsistency: 1 | 2 | 3 | 4 | 5;
  promptControl: 1 | 2 | 3 | 4 | 5;
  motionValue: 1 | 2 | 3 | 4 | 5;
  bestFor: string;
  avoidFor: string;
};

export const PROVIDER_QUALITY_MATRIX: readonly VisualProviderProfile[] = [
  {
    id: "pexels_stock",
    kind: "stock",
    unitCostUsd: 0.0,
    photorealism: 5,
    styleConsistency: 2,
    promptControl: 1,
    motionValue: 5,
    bestFor: "Acción real, geografía, naturaleza, laboratorios y planos de establecimiento en movimiento real.",
    avoidFor: "Conceptos abstractos, recreaciones históricas o escenas donde el stock repite clichés (antenas/observatorios).",
  },
  {
    id: "flux_1",
    kind: "image",
    unitCostUsd: 0.025,
    photorealism: 5,
    styleConsistency: 4,
    promptControl: 4,
    motionValue: 2,
    bestFor: "Reemplazo rentable de stock repetitivo y recreaciones fotorrealistas de alto detalle (37.5% menos que Recraft).",
    avoidFor: "Secuencias que exigen una identidad visual idéntica con style_id persistente.",
  },
  {
    id: "recraft_v4",
    kind: "image",
    unitCostUsd: 0.04,
    photorealism: 4,
    styleConsistency: 5,
    promptControl: 5,
    motionValue: 2,
    bestFor: "Escenas hero, estilo cinematográfico coherente con style_id por documental y composición editorial.",
    avoidFor: "Relleno masivo de planos de contexto cubiertos adecuadamente por stock o FLUX.",
  },
  {
    id: "openai_image",
    kind: "image",
    unitCostUsd: 0.05,
    photorealism: 4,
    styleConsistency: 3,
    promptControl: 5,
    motionValue: 2,
    bestFor: "Composición compleja multi-objeto con seguimiento literal estricto del prompt.",
    avoidFor: "Volumen alto por mayor costo unitario frente a FLUX/Recraft.",
  },
  {
    id: "runway_gen",
    kind: "video",
    unitCostUsd: 0.5,
    photorealism: 4,
    styleConsistency: 4,
    promptControl: 4,
    motionValue: 5,
    bestFor: "Apertura (primeros 30 s) y 3–5 clímax visuales irreemplazables con stock real.",
    avoidFor: "Planos secundarios o expositivos (impacto bajo en retención por USD).",
  },
  {
    id: "veo_gen",
    kind: "video",
    unitCostUsd: 0.96,
    photorealism: 5,
    styleConsistency: 4,
    promptControl: 4,
    motionValue: 5,
    bestFor: "Momentos insignia excepcionales cuando el presupuesto comercial lo justifica expresamente.",
    avoidFor: "Uso generalizado en documentales de bajo/medio costo.",
  },
];

export type VisualSlotRole =
  | "real_world_context"
  | "saturated_stock_replacement"
  | "hero_style_consistent"
  | "complex_multi_object"
  | "opening_or_climax_motion";

export function recommendVisualProvider(
  role: VisualSlotRole,
  opts?: { allowPaidVideo?: boolean },
): VisualProviderProfile {
  switch (role) {
    case "real_world_context":
      return PROVIDER_QUALITY_MATRIX[0]; // pexels_stock
    case "saturated_stock_replacement":
      return PROVIDER_QUALITY_MATRIX[1]; // flux_1
    case "hero_style_consistent":
      return PROVIDER_QUALITY_MATRIX[2]; // recraft_v4
    case "complex_multi_object":
      return PROVIDER_QUALITY_MATRIX[3]; // openai_image
    case "opening_or_climax_motion":
      return opts?.allowPaidVideo ? PROVIDER_QUALITY_MATRIX[4] : PROVIDER_QUALITY_MATRIX[2];
  }
}
