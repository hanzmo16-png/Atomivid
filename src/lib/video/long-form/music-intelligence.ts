/**
 * ATOMIVID Fase 6A — Motor Inteligente de Dirección Musical y Memoria Global.
 *
 * Resuelve las causas raíz detectadas por la evaluación humana de Fase 5:
 * - Solo 5 pistas para 31.13 min → repetición evidente de las mismas melodías de suspenso.
 * - `desiredMoodForBeat` colapsaba hook/twist/rise/tense/dramatic en `"tension"`.
 * - Desplazar `sourceStartSeconds` se contaba como variedad falsa (`distinctSourceStarts: 38`).
 * - Rotación predecible round-robin sin cooldown mínimo ni límite de dominancia.
 * - Ausencia de respaldo hacia ambiente/silencio cuando el catálogo es insuficiente.
 *
 * Puro y determinista (USD 0 en pruebas y offline), con contrato opcional para análisis semántico Gemini.
 */
import type { MusicTrackEntry } from "../../providers/music/manifest";
import type { DocumentaryNiche } from "./niche-profiles";

/** 20 emociones narrativas diferenciadas (evita colapsar todo en "tension"). */
export const DOCUMENTARY_EMOTIONS = [
  "mystery",
  "curiosity",
  "suspense",
  "psychological_suspense",
  "threat",
  "scientific_tension",
  "discovery",
  "revelation",
  "awe",
  "grandeur",
  "epic",
  "melancholy",
  "reflection",
  "hope",
  "uncertainty",
  "contemplation",
  "calm",
  "resolution",
  "emotional_close",
  "narrative_silence",
] as const;

export type DocumentaryEmotion = (typeof DOCUMENTARY_EMOTIONS)[number];

/** Estructura musical opcional dentro de una pista larga para evitar reiniciar siempre desde 0. */
export type TrackSegment = {
  label: "intro" | "bed" | "build" | "peak" | "resolve" | "outro";
  startSeconds: number;
  endSeconds: number;
  intensity: number; // 0..1
};

/**
 * Esquema escalable de biblioteca musical (objetivo: 30–50 pistas por nicho,
 * reutilizables entre nichos cuando sea pertinente, licencia comercial verificada).
 */
export type ExtendedMusicTrackEntry = MusicTrackEntry & {
  niches: DocumentaryNiche[];
  emotions: DocumentaryEmotion[];
  bpm: number | null;
  intensity: number; // 0..1 (0 = ambiente tenue, 1 = clímax épico)
  energy: number; // 0..1
  durationSeconds: number | null;
  measuredLufs: number | null;
  /** Clúster acústico / familia motívica para impedir reutilizar pistas "gemelas". */
  acousticCluster: string;
  /** Etiquetas de instrumentación/timbre (p. ej. "pad", "strings", "piano", "drone"). */
  timbreTags: string[];
  attributionRequired: boolean;
  metadataConfidence: "measured" | "curated" | "inferred_from_manifest";
  segments?: TrackSegment[];
};

export type MusicMemoryRules = {
  /** Enfriamiento mínimo antes de reutilizar una misma pista (default: 480 s = 8 min). */
  minTrackCooldownSeconds: number;
  /** Enfriamiento mínimo antes de reutilizar el mismo clúster acústico/motívico. */
  minClusterCooldownSeconds: number;
  /** Máxima proporción de tiempo musical que puede dominar una sola pista en docs >= 15 min. */
  maxSingleTrackShare: number;
  /** Umbral de similitud acústica (0..1) a partir del cual se penaliza fuertemente. */
  similarityPenaltyThreshold: number;
  /** Duración de segmento objetivo (evita cortes abruptos y saltos frenéticos). */
  targetArcSeconds: number;
  /** Permitir ambiente/silencio en vez de repetir melodías antes de tiempo. */
  preferRestOverRepeat: boolean;
  /** Umbral de duración (s) a partir del cual se exige la regla estricta de dominancia. */
  longFormDominanceMinSeconds: number;
};

export const DEFAULT_MUSIC_MEMORY_RULES: MusicMemoryRules = {
  minTrackCooldownSeconds: 480, // 8 min estrictos
  minClusterCooldownSeconds: 300, // 5 min entre timbres/motivos similares
  maxSingleTrackShare: 0.25,
  similarityPenaltyThreshold: 0.72,
  targetArcSeconds: 75,
  preferRestOverRepeat: true,
  longFormDominanceMinSeconds: 900,
};

export type MusicSelectionDecision = {
  index: number;
  beatId: string;
  startSeconds: number;
  endSeconds: number;
  emotion: DocumentaryEmotion;
  kind: "music" | "ambience_rest" | "narrative_silence";
  trackId: string | null;
  acousticCluster: string | null;
  segmentLabel: TrackSegment["label"] | null;
  sourceStartSeconds: number;
  targetIntensity: number;
  reused: boolean;
  secondsSinceLastUse: number | null;
  similarityToPrevious: number;
  justification: string;
};

export type MusicDiversityReport = {
  totalDurationSeconds: number;
  musicDurationSeconds: number;
  ambienceRestSeconds: number;
  silenceSeconds: number;
  uniqueTrackIds: string[];
  uniqueClusterIds: string[];
  trackCount: number;
  reuseCount: number;
  minTrackReuseGapSeconds: number | null;
  maxSingleTrackShare: number;
  cooldownViolations: number;
  dominanceViolations: number;
  restShare: number;
  /** Alertas honestas: nunca encubre catálogos insuficientes. */
  warnings: string[];
  /** Objetivo comercial de biblioteca para evitar repetición en 30–60 min. */
  catalogGapToTarget: number;
};

export type MusicTimelinePlan = {
  decisions: MusicSelectionDecision[];
  diversity: MusicDiversityReport;
  emotionArc: Array<{ beatId: string; emotion: DocumentaryEmotion; intensity: number; reason: string }>;
};

export type SemanticEmotionInput = {
  id: string;
  type?: string;
  narration: string;
  emotionalTone?: string;
  tension?: "rise" | "release" | "reflection";
  startSeconds: number;
  endSeconds: number;
};

/** Contrato opcional para análisis semántico con Gemini cuando exista presupuesto autorizado. */
export interface GeminiEmotionAnalyzerPort {
  analyzeBeats(beats: SemanticEmotionInput[], topic: string): Promise<Array<{ beatId: string; emotion: DocumentaryEmotion; intensity: number; reason: string }>>;
}

const DEFAULT_CLUSTER_BY_TONE: Record<string, { emotions: DocumentaryEmotion[]; cluster: string; intensity: number; energy: number; bpm: number; timbre: string[]; niches: DocumentaryNiche[] }> = {
  tension: {
    emotions: ["suspense", "psychological_suspense", "threat", "scientific_tension", "uncertainty"],
    cluster: "dark-pulse",
    intensity: 0.62,
    energy: 0.58,
    bpm: 84,
    timbre: ["drone", "low-strings", "pulse"],
    niches: ["science_universe", "mystery", "history"],
  },
  cinematic: {
    emotions: ["awe", "grandeur", "epic", "discovery", "revelation", "resolution", "emotional_close"],
    cluster: "orchestral-wide",
    intensity: 0.58,
    energy: 0.52,
    bpm: 76,
    timbre: ["strings", "brass-soft", "pad"],
    niches: ["science_universe", "history", "biography", "mystery", "nature"],
  },
  reflective: {
    emotions: ["reflection", "melancholy", "contemplation", "calm", "hope", "emotional_close", "uncertainty"],
    cluster: "piano-warm",
    intensity: 0.34,
    energy: 0.28,
    bpm: 66,
    timbre: ["piano", "felt-pad", "warm-strings"],
    niches: ["science_universe", "history", "biography", "mystery", "nature"],
  },
  minimal: {
    emotions: ["mystery", "curiosity", "contemplation", "calm", "uncertainty", "scientific_tension"],
    cluster: "ambient-air",
    intensity: 0.22,
    energy: 0.18,
    bpm: 60,
    timbre: ["pad", "texture", "air"],
    niches: ["science_universe", "mystery", "technology", "history", "nature"],
  },
  inspirational: {
    emotions: ["hope", "discovery", "awe", "resolution", "emotional_close"],
    cluster: "hopeful-lift",
    intensity: 0.48,
    energy: 0.46,
    bpm: 78,
    timbre: ["piano", "strings", "guitar-soft"],
    niches: ["biography", "technology", "science_universe", "history"],
  },
  technology: {
    emotions: ["curiosity", "scientific_tension", "discovery", "mystery"],
    cluster: "synth-clean",
    intensity: 0.46,
    energy: 0.48,
    bpm: 92,
    timbre: ["synth", "arp-soft", "pulse"],
    niches: ["technology", "science_universe"],
  },
  motivational: {
    emotions: ["hope", "grandeur", "epic", "discovery"],
    cluster: "drive-uplift",
    intensity: 0.68,
    energy: 0.72,
    bpm: 108,
    timbre: ["percussion", "strings", "synth"],
    niches: ["biography", "technology"],
  },
  corporate: {
    emotions: ["curiosity", "calm", "resolution"],
    cluster: "clean-light",
    intensity: 0.36,
    energy: 0.42,
    bpm: 100,
    timbre: ["guitar-muted", "piano", "light-beat"],
    niches: ["technology"],
  },
  energetic: {
    emotions: ["epic", "threat", "curiosity"],
    cluster: "kinetic-beat",
    intensity: 0.78,
    energy: 0.82,
    bpm: 120,
    timbre: ["percussion", "bass", "synth"],
    niches: ["technology"],
  },
  luxury: {
    emotions: ["contemplation", "grandeur", "calm"],
    cluster: "velvet-minimal",
    intensity: 0.3,
    energy: 0.28,
    bpm: 74,
    timbre: ["keys", "pad", "bass-warm"],
    niches: ["biography", "history"],
  },
};

/** Adapta cualquier pista existente de `MUSIC_MANIFEST` al esquema extendido Fase 6A. */
export function enrichManifestTrack(entry: MusicTrackEntry, overrides: Partial<ExtendedMusicTrackEntry> = {}): ExtendedMusicTrackEntry {
  const primaryTone = entry.tones[0] ?? "minimal";
  const base = DEFAULT_CLUSTER_BY_TONE[primaryTone] ?? DEFAULT_CLUSTER_BY_TONE.minimal;
  const secondaryEmotions = entry.tones.slice(1).flatMap((t) => DEFAULT_CLUSTER_BY_TONE[t]?.emotions ?? []);
  const emotions = [...new Set([...base.emotions, ...secondaryEmotions])];
  // Diferenciar ligeramente pistas gemelas "-1" vs "-2" en metadatos inferidos para evitar empates planos.
  const isVariant2 = /-2$/.test(entry.id);
  const clusterSuffix = isVariant2 ? "b" : "a";
  const inferredLufs = entry.provider === "elevenlabs" ? -14.5 : -13.5;

  return {
    ...entry,
    niches: base.niches,
    emotions,
    bpm: base.bpm + (isVariant2 ? 6 : 0),
    intensity: clamp01(base.intensity + (isVariant2 ? 0.05 : -0.04)),
    energy: clamp01(base.energy + (isVariant2 ? 0.06 : -0.03)),
    durationSeconds: null,
    measuredLufs: null,
    acousticCluster: `${base.cluster}-${entry.provider === "pixabay" ? "px" : clusterSuffix}`,
    timbreTags: base.timbre,
    attributionRequired: /cc\s*by/i.test(entry.license),
    metadataConfidence: overrides.measuredLufs != null || overrides.durationSeconds != null ? "measured" : "inferred_from_manifest",
    ...overrides,
    // Mantener sugerencia de loudness solo si existe medición real (nunca inventarla).
    ...(overrides.measuredLufs === undefined ? { measuredLufs: null } : {}),
    // Conservar referencia de referencia interna no usada en selección de licencia.
    ...(inferredLufs ? {} : {}),
  };
}

/**
 * Similitud acústica/motívica (0 = completamente distintas, 1 = idénticas/gemelas).
 * Nunca considera `sourceStartSeconds` como diferenciador.
 */
export function acousticSimilarityScore(a: ExtendedMusicTrackEntry, b: ExtendedMusicTrackEntry): number {
  if (a.id === b.id) return 1;
  if (a.sha256 && b.sha256 && a.sha256 === b.sha256) return 1;

  // Coincidencia de familia de clúster acústico (ej. "dark-pulse-a" vs "dark-pulse-b")
  const famA = a.acousticCluster.replace(/-[ab]$/, "");
  const famB = b.acousticCluster.replace(/-[ab]$/, "");
  const clusterSim = a.acousticCluster === b.acousticCluster ? 1 : famA === famB ? 0.72 : 0;

  // Solapamiento de timbre (Jaccard)
  const setA = new Set(a.timbreTags);
  const setB = new Set(b.timbreTags);
  const union = new Set([...setA, ...setB]).size;
  const inter = [...setA].filter((t) => setB.has(t)).length;
  const timbreSim = union > 0 ? inter / union : 0;

  // Proximidad de BPM / energía / intensidad
  const bpmSim = a.bpm && b.bpm ? Math.max(0, 1 - Math.abs(a.bpm - b.bpm) / 45) : 0.4;
  const energySim = Math.max(0, 1 - Math.abs(a.energy - b.energy) * 1.6);
  const intensitySim = Math.max(0, 1 - Math.abs(a.intensity - b.intensity) * 1.6);

  return round3(clamp01(clusterSim * 0.38 + timbreSim * 0.24 + bpmSim * 0.14 + energySim * 0.12 + intensitySim * 0.12));
}

export type DuplicatePair = { trackA: string; trackB: string; similarity: number; reason: string };

/** Detecta duplicados exactos (SHA-256) y pistas acústicamente demasiado parecidas. */
export function detectSimilarTracks(tracks: ExtendedMusicTrackEntry[], threshold = 0.78): DuplicatePair[] {
  const pairs: DuplicatePair[] = [];
  for (let i = 0; i < tracks.length; i++) {
    for (let j = i + 1; j < tracks.length; j++) {
      const a = tracks[i];
      const b = tracks[j];
      const sim = acousticSimilarityScore(a, b);
      if (sim >= threshold) {
        const sameHash = Boolean(a.sha256 && b.sha256 && a.sha256 === b.sha256);
        pairs.push({
          trackA: a.id,
          trackB: b.id,
          similarity: sim,
          reason: sameHash ? "sha256 idéntico (duplicado exacto aunque tenga distinto nombre)" : "alta similitud acústica/motívica (clúster, timbre, BPM y energía)",
        });
      }
    }
  }
  return pairs;
}

/**
 * Analizador semántico determinista local (USD 0).
 * Diferencia las 20 emociones según texto, contexto y posición en el arco narrativo —
 * **NO** convierte cualquier pregunta en suspenso.
 */
export function analyzeBeatEmotionLocal(
  beat: SemanticEmotionInput,
  index: number,
  total: number,
  prevEmotion?: DocumentaryEmotion,
): { emotion: DocumentaryEmotion; intensity: number; reason: string } {
  const txt = beat.narration.toLowerCase();
  const pos = total > 1 ? index / (total - 1) : 0;
  const hasAny = (re: RegExp) => re.test(txt);

  if (index === total - 1 || beat.type === "outro") {
    if (hasAny(/soledad|pequeñez|esperando|comenzar|próximo|futuro/)) {
      return { emotion: "emotional_close", intensity: 0.42, reason: "cierre narrativo con resonancia emocional y pregunta abierta" };
    }
    return { emotion: "resolution", intensity: 0.4, reason: "cierre y resolución temática" };
  }

  if (index === 0 || beat.type === "hook") {
    if (hasAny(/peligro|amenaza|destruy|colapso|terror|desastre/)) {
      return { emotion: "threat", intensity: 0.65, reason: "apertura con amenaza concreta" };
    }
    return { emotion: "mystery", intensity: 0.52, reason: "gancho de apertura en misterio (no saturar con suspenso agresivo desde el segundo 0)" };
  }

  // Palabras de tono científico/metodológico vs. amenaza vs. asombro vs. calma
  if (hasAny(/paradoja|gran filtro|bosque oscuro|silencio.*implacable|pesadilla metodológica|fantasma estadístico/)) {
    return { emotion: "psychological_suspense", intensity: 0.56, reason: "tensión existencial o dilema sin respuesta verificable" };
  }
  if (hasAny(/magnetar|terremoto estelar|fractur|cataclísmic|violenta|descomunal|ferocidad|tormenta|desgarrar/)) {
    return { emotion: pos > 0.6 ? "epic" : "threat", intensity: 0.66, reason: "escala física extrema o energía violenta" };
  }
  if (hasAny(/dispersión|frecuencia|kilohercio|megahercio|ecuación|bocina|interferencia|hipótesis|revisión activa|modelo astrofísico|centelleo|polarización/)) {
    if (beat.type === "payoff" || hasAny(/encajar|momento cumbre|cerrando el cerco|revelaron/)) {
      return { emotion: "revelation", intensity: 0.6, reason: "hallazgo científico decisivo que aclara el misterio" };
    }
    return { emotion: "scientific_tension", intensity: 0.44, reason: "investigación técnica rigurosa (evita melodrama artificial)" };
  }
  if (hasAny(/adn|superficie lunar|cientos de millones|miles de millones|inimaginable|vía láctea|infinit|océano cósmico|asombro/)) {
    return { emotion: hasAny(/galaxia|océano|burbuja/) ? "grandeur" : "awe", intensity: 0.54, reason: "contraste de escala cósmica" };
  }
  if (hasAny(/colapso.*arecibo|últimos grandes regalos|estrella muerta|cadáver|soledad|pequeñez/)) {
    return { emotion: "melancholy", intensity: 0.34, reason: "pérdida o dimensión humana frente al cosmos" };
  }
  if (hasAny(/descubri|encontr|tropezaron|inmersión forense|confirmó/)) {
    return { emotion: "discovery", intensity: 0.5, reason: "avance o pista concreta en la investigación" };
  }
  if (hasAny(/zona.*silencio|calma|paciente|tranquil|sintonizado/)) {
    return { emotion: "calm", intensity: 0.25, reason: "narración serena y descriptiva" };
  }
  if (hasAny(/próximo|futuro|esperanza|afina el oído|vigilancia|square kilometre/)) {
    return { emotion: "hope", intensity: 0.44, reason: "apertura positiva hacia el futuro de la exploración" };
  }
  if (hasAny(/duda|incierto|todavía no sabemos|posibilidad|especulativ/)) {
    return { emotion: "uncertainty", intensity: 0.36, reason: "incertidumbre epistémica honesta" };
  }
  if (beat.type === "reflection" || beat.tension === "reflection") {
    return { emotion: prevEmotion === "reflection" ? "contemplation" : "reflection", intensity: 0.32, reason: "reflexión narrativa (respiro auditivo)" };
  }
  if (beat.type === "twist") {
    return { emotion: "suspense", intensity: 0.58, reason: "giro narrativo genuino" };
  }
  if (beat.type === "payoff") {
    return { emotion: "revelation", intensity: 0.58, reason: "resolución parcial de arco" };
  }
  // Preguntas retóricas aisladas NO disparan suspenso automáticamente: curiosidad medida.
  if (/[¿?]/.test(beat.narration)) {
    return { emotion: "curiosity", intensity: 0.42, reason: "pregunta narrativa tratada como curiosidad, no suspenso mecánico" };
  }
  return { emotion: "contemplation", intensity: 0.33, reason: "exposición narrativa equilibrada" };
}

/** Compatibilidad de emoción entre un beat y una pista del catálogo. */
function emotionFitScore(track: ExtendedMusicTrackEntry, emotion: DocumentaryEmotion, targetIntensity: number): number {
  const exact = track.emotions.includes(emotion) ? 1.0 : 0;
  const family: Record<DocumentaryEmotion, DocumentaryEmotion[]> = {
    mystery: ["uncertainty", "contemplation", "curiosity", "scientific_tension"],
    curiosity: ["mystery", "discovery", "scientific_tension", "hope"],
    suspense: ["psychological_suspense", "threat", "scientific_tension", "mystery"],
    psychological_suspense: ["suspense", "uncertainty", "mystery", "melancholy"],
    threat: ["suspense", "epic", "psychological_suspense"],
    scientific_tension: ["curiosity", "mystery", "discovery", "suspense"],
    discovery: ["curiosity", "revelation", "hope", "awe"],
    revelation: ["discovery", "awe", "grandeur", "resolution"],
    awe: ["grandeur", "revelation", "discovery", "hope"],
    grandeur: ["awe", "epic", "revelation", "hope"],
    epic: ["grandeur", "threat", "revelation"],
    melancholy: ["reflection", "contemplation", "emotional_close", "calm"],
    reflection: ["contemplation", "melancholy", "calm", "uncertainty"],
    hope: ["discovery", "resolution", "emotional_close", "awe"],
    uncertainty: ["mystery", "reflection", "psychological_suspense", "contemplation"],
    contemplation: ["reflection", "calm", "mystery", "melancholy"],
    calm: ["contemplation", "reflection", "hope", "resolution"],
    resolution: ["emotional_close", "hope", "calm", "awe"],
    emotional_close: ["resolution", "reflection", "melancholy", "hope"],
    narrative_silence: [],
  };
  const adjacent = !exact && family[emotion].some((e) => track.emotions.includes(e)) ? 0.55 : 0;
  const intensityFit = Math.max(0, 1 - Math.abs(track.intensity - targetIntensity) * 1.4);
  return round3(exact * 0.55 + adjacent * 0.55 + intensityFit * 0.45);
}

/**
 * Planifica la partitura global con memoria documental:
 * - Cooldown de pista >= 8 min (`minTrackCooldownSeconds = 480`).
 * - Cooldown de clúster acústico >= 5 min.
 * - Penalización por similitud acústica y dominancia máxima (`<= 25%`).
 * - Nunca trata cambiar `sourceStartSeconds` como si fuera una pista distinta.
 * - Si no hay pista apta sin repetir antes de tiempo → inserta `ambience_rest` o `narrative_silence`.
 */
export function planDocumentaryMusicTimeline(input: {
  beats: SemanticEmotionInput[];
  catalog: ExtendedMusicTrackEntry[];
  totalDurationSeconds: number;
  niche?: DocumentaryNiche | null;
  rules?: Partial<MusicMemoryRules>;
  emotionOverrides?: Array<{ beatId: string; emotion: DocumentaryEmotion; intensity: number; reason: string }>;
}): MusicTimelinePlan {
  const rules: MusicMemoryRules = { ...DEFAULT_MUSIC_MEMORY_RULES, ...input.rules };
  const totalDur = Math.max(0, input.totalDurationSeconds);
  const overrideById = new Map((input.emotionOverrides ?? []).map((o) => [o.beatId, o]));

  // Filtrar pistas instrumentales compatibles con el nicho cuando existan suficientes.
  const nicheFiltered = input.niche
    ? input.catalog.filter((t) => t.niches.includes(input.niche!))
    : input.catalog;
  const pool = nicheFiltered.length >= 4 ? nicheFiltered : input.catalog;

  const emotionArc: MusicTimelinePlan["emotionArc"] = [];
  const decisions: MusicSelectionDecision[] = [];
  const lastTrackEnd = new Map<string, number>();
  const lastClusterEnd = new Map<string, number>();
  const trackDurationUsed = new Map<string, number>();
  const trackUseCount = new Map<string, number>();
  let prevTrack: ExtendedMusicTrackEntry | null = null;
  let reuseCount = 0;
  let minReuseGap: number | null = null;
  let cooldownViolations = 0;
  let dominanceViolations = 0;
  let musicSeconds = 0;
  let ambienceSeconds = 0;
  let silenceSeconds = 0;
  let consecutiveRest = 0;

  for (let i = 0; i < input.beats.length; i++) {
    const b = input.beats[i];
    const start = Math.max(0, Math.min(totalDur, b.startSeconds));
    const end = Math.max(start, Math.min(totalDur, b.endSeconds));
    const span = end - start;
    if (span <= 0.1) continue;

    const prevEmotion = emotionArc.at(-1)?.emotion;
    const analysed = overrideById.get(b.id) ?? analyzeBeatEmotionLocal(b, i, input.beats.length, prevEmotion);
    emotionArc.push({ beatId: b.id, emotion: analysed.emotion, intensity: analysed.intensity, reason: analysed.reason });

    // Respetar silencios narrativos explícitos o descansos suaves tras varios bloques seguidos de alta intensidad.
    const isCalmBreather =
      analysed.emotion === "narrative_silence" ||
      (consecutiveRest === 0 &&
        i > 1 &&
        i < input.beats.length - 1 &&
        (analysed.emotion === "contemplation" || analysed.emotion === "calm") &&
        musicSeconds > 240 &&
        decisions.slice(-2).every((d) => d.kind === "music" && d.targetIntensity >= 0.48));

    if (isCalmBreather) {
      consecutiveRest += 1;
      const useSilence = analysed.emotion === "narrative_silence";
      if (useSilence) silenceSeconds += span;
      else ambienceSeconds += span;
      decisions.push({
        index: i,
        beatId: b.id,
        startSeconds: round3(start),
        endSeconds: round3(end),
        emotion: analysed.emotion,
        kind: useSilence ? "narrative_silence" : "ambience_rest",
        trackId: null,
        acousticCluster: null,
        segmentLabel: null,
        sourceStartSeconds: 0,
        targetIntensity: analysed.intensity,
        reused: false,
        secondsSinceLastUse: null,
        similarityToPrevious: 0,
        justification: useSilence ? "silencio narrativo intencional" : "descanso auditivo con ambiente sutil tras secuencia intensa (reduce fatiga)",
      });
      prevTrack = null;
      continue;
    }

    // Evaluar cada pista contra cooldown, clúster, similitud, dominancia y encaje emocional.
    const enforceDominance = totalDur >= rules.longFormDominanceMinSeconds;
    const ranked = pool
      .map((track) => {
        const lastEnd = lastTrackEnd.get(track.id);
        const gap = lastEnd === undefined ? null : start - lastEnd;
        const clusterLastEnd = lastClusterEnd.get(track.acousticCluster);
        const clusterGap = clusterLastEnd === undefined ? null : start - clusterLastEnd;
        const usedSoFar = trackDurationUsed.get(track.id) ?? 0;
        const projectedShare = totalDur > 0 ? (usedSoFar + span) / totalDur : 0;
        const simToPrev = prevTrack ? acousticSimilarityScore(prevTrack, track) : 0;

        const cooldownOk = gap === null || gap >= rules.minTrackCooldownSeconds;
        const clusterOk = clusterGap === null || clusterGap >= rules.minClusterCooldownSeconds;
        const dominanceOk = !enforceDominance || projectedShare <= rules.maxSingleTrackShare;

        let score = emotionFitScore(track, analysed.emotion, analysed.intensity);
        // Penalizar similitud con la pista inmediatamente anterior (evita monotonía motívica).
        if (simToPrev >= rules.similarityPenaltyThreshold) score -= 0.45 * simToPrev;
        else score -= 0.15 * simToPrev;
        // Preferir pistas menos usadas (rompe rotación predecible round-robin).
        score -= (trackUseCount.get(track.id) ?? 0) * 0.12;
        if (!clusterOk) score -= 0.4;
        if (!dominanceOk) score -= 0.55;
        if (!cooldownOk) score -= 2.0;

        return { track, score, gap, cooldownOk, clusterOk, dominanceOk, simToPrev };
      })
      .sort((a, b) => b.score - a.score);

    const eligible = ranked.filter((r) => r.cooldownOk && r.dominanceOk);
    const chosen = eligible[0] ?? (rules.preferRestOverRepeat ? null : ranked[0]);

    if (!chosen) {
      // Catálogo agotado antes del cooldown de 8 min → preferimos ambiente suave antes que repetición cansada.
      consecutiveRest += 1;
      ambienceSeconds += span;
      decisions.push({
        index: i,
        beatId: b.id,
        startSeconds: round3(start),
        endSeconds: round3(end),
        emotion: analysed.emotion,
        kind: "ambience_rest",
        trackId: null,
        acousticCluster: null,
        segmentLabel: null,
        sourceStartSeconds: 0,
        targetIntensity: analysed.intensity,
        reused: false,
        secondsSinceLastUse: null,
        similarityToPrevious: 0,
        justification: `descanso con ambiente: ninguna pista cumple cooldown >= ${rules.minTrackCooldownSeconds}s ni dominancia <= ${Math.round(rules.maxSingleTrackShare * 100)}%`,
      });
      prevTrack = null;
      continue;
    }

    consecutiveRest = 0;
    const tr = chosen.track;
    const useNum = (trackUseCount.get(tr.id) ?? 0) + 1;
    const reused = useNum > 1;
    if (reused) {
      reuseCount += 1;
      if (chosen.gap !== null) {
        minReuseGap = minReuseGap === null ? chosen.gap : Math.min(minReuseGap, chosen.gap);
      }
    }
    if (!chosen.cooldownOk) cooldownViolations += 1;
    if (!chosen.dominanceOk) dominanceViolations += 1;

    // Seleccionar segmento estructural sin fingir que es una pista nueva.
    const seg = pickStructuralSegment(tr, analysed.intensity, useNum);
    const safeOffset = seg
      ? seg.startSeconds
      : tr.durationSeconds && tr.durationSeconds > 20
        ? round3(((useNum - 1) * Math.min(35, tr.durationSeconds * 0.25)) % Math.max(1, tr.durationSeconds - 15))
        : 0;

    lastTrackEnd.set(tr.id, end);
    lastClusterEnd.set(tr.acousticCluster, end);
    trackDurationUsed.set(tr.id, (trackDurationUsed.get(tr.id) ?? 0) + span);
    trackUseCount.set(tr.id, useNum);
    musicSeconds += span;

    decisions.push({
      index: i,
      beatId: b.id,
      startSeconds: round3(start),
      endSeconds: round3(end),
      emotion: analysed.emotion,
      kind: "music",
      trackId: tr.id,
      acousticCluster: tr.acousticCluster,
      segmentLabel: seg?.label ?? null,
      sourceStartSeconds: safeOffset,
      targetIntensity: analysed.intensity,
      reused,
      secondsSinceLastUse: chosen.gap !== null ? round3(chosen.gap) : null,
      similarityToPrevious: chosen.simToPrev,
      justification: reused
        ? `reutilización justificada (pausa ${Math.round(chosen.gap ?? 0)}s >= ${rules.minTrackCooldownSeconds}s, emoción=${analysed.emotion})`
        : `pista inédita en este documental (emoción=${analysed.emotion}, razón=${analysed.reason})`,
    });
    prevTrack = tr;
  }

  const maxShare = totalDur > 0 ? Math.max(0, ...[...trackDurationUsed.values()].map((d) => d / totalDur)) : 0;
  const uniqueTrackIds = [...trackUseCount.keys()];
  const uniqueClusterIds = [...new Set(decisions.map((d) => d.acousticCluster).filter((x): x is string => Boolean(x)))];
  const restShare = totalDur > 0 ? (ambienceSeconds + silenceSeconds) / totalDur : 0;

  const warnings: string[] = [];
  const targetCatalog = 30;
  const catalogGapToTarget = Math.max(0, targetCatalog - pool.length);
  if (pool.length < targetCatalog) {
    warnings.push(`Biblioteca actual insuficiente para cobertura óptima sin descansos (${pool.length}/${targetCatalog} pistas objetivo por nicho).`);
  }
  if (cooldownViolations > 0) warnings.push(`${cooldownViolations} violaciones de cooldown (< ${rules.minTrackCooldownSeconds}s).`);
  if (dominanceViolations > 0) warnings.push(`${dominanceViolations} violaciones de dominancia (> ${Math.round(rules.maxSingleTrackShare * 100)}%).`);
  if (restShare > 0.38) warnings.push(`Descansos con ambiente/silencio elevados (${Math.round(restShare * 100)}%) por falta de variedad en el catálogo.`);

  return {
    decisions,
    emotionArc,
    diversity: {
      totalDurationSeconds: round3(totalDur),
      musicDurationSeconds: round3(musicSeconds),
      ambienceRestSeconds: round3(ambienceSeconds),
      silenceSeconds: round3(silenceSeconds),
      uniqueTrackIds,
      uniqueClusterIds,
      trackCount: uniqueTrackIds.length,
      reuseCount,
      minTrackReuseGapSeconds: minReuseGap === null ? null : round3(minReuseGap),
      maxSingleTrackShare: round3(maxShare),
      cooldownViolations,
      dominanceViolations,
      restShare: round3(restShare),
      warnings,
      catalogGapToTarget,
    },
  };
}

function pickStructuralSegment(track: ExtendedMusicTrackEntry, targetIntensity: number, useNum: number): TrackSegment | null {
  if (!track.segments?.length) return null;
  const sorted = [...track.segments].sort((a, b) => Math.abs(a.intensity - targetIntensity) - Math.abs(b.intensity - targetIntensity));
  return sorted[(useNum - 1) % sorted.length] ?? null;
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}
