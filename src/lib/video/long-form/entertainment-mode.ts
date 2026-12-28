/**
 * ATOMIVID V6 — Modo Entretenimiento & Cine (aditivo sobre V6, cero motores paralelos).
 *
 * Filosofía:
 *   ENTRETENER PRIMERO · INFORMAR COMO COMPLEMENTO · MONETIZAR COMO OBJETIVO COMERCIAL.
 *
 * Qué agrega sin alterar flujos legacy ni planes ya confirmados:
 * 1. Voz oficial de referencia en modo entretenimiento: **Brian** (`BRIAN_VOICE_REFERENCE`,
 *    `nPczCjzI2devNBz1zQrb`, ElevenLabs premade multilingüe — verificada en
 *    `src/lib/podcast/v3/wizard.ts:154` y `src/lib/audio-studio/model.ts:71,80`).
 *    Decisión explícita del propietario: **NO** usar David (`THERMOPYLAE_VOICE_REFERENCE`)
 *    ni la voz clonada del propietario (`CeFSZuaHs4SxcBxb9nCr`) como default documental.
 *    Nunca sustituye a Brian en silencio.
 * 2. Directrices de guion y revisión orientadas a retención, curiosidad,
 *    tensión, revelaciones cada 30–60 s y alineación título/miniatura/apertura
 *    (incorporando patrones de LEMMiNO, Melodysheep, OutlierKit 2026 y VIDITO),
 *    manteniendo honestidad epistémica (especulaciones marcadas como hipótesis,
 *    nunca presentadas como hechos demostrados).
 * 3. Inteligencia de edición (`selectSceneEditingIntent`) por intención narrativa.
 * 4. Gate creativo y comercial (`evaluateCreativeCommercialGate`), separado del
 *    gate técnico: un MP4 técnicamente válido NO queda aprobado comercialmente
 *    si parece una presentación de fotos estáticas (`TRUE_MOTION < 60%`).
 * 5. Estimador transparente de costos reales (incluyendo cómputo de render y contingencia)
 *    para muestra de 3 min y producción de 30 min.
 */
import type { BeatType, Shot } from "./types";
import { resolveMixProfile, type MixProfileId } from "./audio-engineering";

/**
 * Voz oficial elegida por Hans para nuevas producciones de entretenimiento en español:
 * Brian de ElevenLabs (`premade` multilingüe, base inglesa, timbre profundo y cálido).
 * Verificada en `src/lib/podcast/v3/wizard.ts:154` (episodio cfe92253) y
 * `src/lib/audio-studio/model.ts:71,80`.
 */
export const BRIAN_VOICE_REFERENCE = {
  voiceId: "nPczCjzI2devNBz1zQrb",
  label: "Brian",
  category: "premade",
  sourceRef: "src/lib/podcast/v3/wizard.ts:154, src/lib/audio-studio/model.ts:71,80",
  nativeLanguage: "en",
  multilingual: true,
  modelId: "eleven_multilingual_v2",
  settings: {
    stability: 0.45,
    similarity_boost: 0.75,
    style: 0.2,
    use_speaker_boost: true,
    speed: 1.0,
  },
  /** Voz clonada del propietario: PROHIBIDA como voz por defecto en nuevos documentales. */
  clonedVoiceForbiddenAsDefault: "CeFSZuaHs4SxcBxb9nCr",
} as const;

/**
 * Nota histórica: voz usada en el video de los 300 espartanos (`video-004-thermopylae`).
 * NO es el default actual (Hans seleccionó expresamente a **Brian**, `BRIAN_VOICE_REFERENCE`).
 */
export const THERMOPYLAE_VOICE_REFERENCE = {
  voiceId: "cCYjmrGZaI86GUJ7F2Nn",
  label: "David - Audiobook & Documentary",
  sourceRef: "video-004-thermopylae (DECISIONS.md:362, src/lib/video/reel-voices.ts:15)",
  nativeLanguage: "en",
  modelId: "eleven_multilingual_v2",
  settings: {
    stability: 0.45,
    similarity_boost: 0.75,
    style: 0.2,
    use_speaker_boost: true,
    speed: 1.0,
  },
  clonedVoiceForbiddenAsDefault: "CeFSZuaHs4SxcBxb9nCr",
} as const;

export const ENTERTAINMENT_MODE_TARGETS = {
  /** Mínimo de tiempo visual en movimiento REAL (video real / clip IA / animación con profundidad). */
  minTrueMotionShare: 0.6,
  /** Los primeros 30 s deben tener estándar visual premium. */
  openingShowcaseSeconds: 30,
  openingMinTrueMotionShare: 0.75,
  /** Fotografías completamente estáticas deben ser excepcionales (ej. retratos/pruebas verificadas). */
  maxStaticShare: 0.05,
  /** Tarjetas de texto excepcionales. */
  maxCardShare: 0.03,
  /** Gancho de curiosidad obligatorio dentro de los primeros 5 segundos. */
  hookMaxSeconds: 5,
  /** Ritmo de micro-revelaciones / preguntas abiertas / giros narrativos. */
  curiosityLoopMinSec: 30,
  curiosityLoopMaxSec: 60,
  /** Mezcla de audio comercial para YouTube. */
  targetLufsMin: -17.0,
  targetLufsMax: -14.0,
  maxTruePeakDbtp: -1.0,
  /** Nivel efectivo mínimo de la música bajo narración (dB relativos a voz). Evita mezclas enterradas como −20 dB. */
  minMusicUnderVoiceDb: -17.5,
  /** Energía mínima medida DIRECTAMENTE en pausas de narración del MP4 final (sin música cae < −48 dBFS). */
  minMusicGapAudibleDb: -36.0,
  /** Variedad musical obligatoria (evita repetir una única pista durante todo el video). */
  minDistinctMusicTracksShort: 2, // videos >= 120 s
  minDistinctMusicTracksLong: 3, // videos >= 600 s
  /** Cobertura mínima de atmósfera inmersiva (`role: "ambience"`) sobre la línea no silenciosa. */
  minAmbienceCoverageShare: 0.5,
  /** Máximo tolerable de silencio muerto no intencional en el MP4 final. */
  maxUnintendedSilenceSeconds: 2.0,
  /** Fase 6: objetivos perceptuales reales para documentales comerciales largos (perfil B por defecto). */
  fase6TargetMusicUnderVoiceDb: [-23.0, -19.0] as readonly [number, number],
  fase6TargetSeparationDb: [18.0, 24.0] as readonly [number, number],
  fase6MinTrackCooldownSeconds: 480,
  fase6MaxTruePeakDbtp: -1.5,
} as const;

export const ENTERTAINMENT_THEMES = [
  "extraterrestrials",
  "ancient_civilizations",
  "historical_mysteries",
  "conspiracies",
  "parallel_universes",
  "unexplained_phenomena",
  "speculative_scifi",
] as const;

export type EntertainmentTheme = (typeof ENTERTAINMENT_THEMES)[number];

export type EditingIntent = "accelerate" | "tension" | "reveal" | "detail" | "hold" | "establish";

export type SceneEditingPlan = {
  shotId: string;
  intent: EditingIntent;
  preferVideo: boolean;
  /** Escala objetivo para duración relativa del plano (p. ej. 0.75 acelera en hook/twist; 1.25 sostiene en revelación). */
  pacingFactor: number;
  why: string;
};

/**
 * Directrices de escritura para modo entretenimiento (`styleMode: "entertainment"`).
 * Reemplaza el tono enciclopédico/académico por narrativa cinematográfica de misterio y retención
 * (patrones verificados de LEMMiNO, Melodysheep, OutlierKit 2026 y VIDITO), manteniendo rigor
 * epistémico: la ciencia y la historia son punto de partida; las hipótesis y escenarios
 * especulativos se marcan claramente como posibilidades, nunca como hechos.
 */
export const ENTERTAINMENT_WRITER_DIRECTIVES = `MODO ENTRETENIMIENTO Y CINE (PRIORIDAD COMERCIAL DE YOUTUBE):
Objetivo: entretener primero, informar como complemento y maximizar retención, curiosidad, engagement y suscripciones.
NO escribas una clase académica ni una entrada de enciclopedia. Escribe una experiencia cinematográfica que genere emoción, misterio, tensión y sorpresa.

REGLAS NARRATIVAS OBLIGATORIAS (REFERENCIAS: LEMMiNO · Melodysheep · OutlierKit 2026 · VIDITO):
1. GANCHO 0–5 s (SIN INTRO NI SALUDO): abre en frío con una pregunta perturbadora, paradoja o escena intensa que el espectador NECESITE resolver (ej. «¿Y si la primera señal de una civilización extraterrestre ya hubiera pasado frente a nosotros y nadie hubiera sabido reconocerla?»). Prohibidos saludos, logos, definiciones lentas o introducciones de libro de texto.
2. PROMESA ALINEADA: título, miniatura y primeros 15 segundos responden a la MISMA promesa narrativa — el pago final debe responder exactamente esa pregunta.
3. BUCLES DE CURIOSIDAD CADA 30–60 s (ESTRUCTURA NOVELA DE MISTERIO): cada bloque responde una pregunta parcial y abre otra mayor inmediatamente (giro, pista, contradicción o cambio de perspectiva cada 30–60 s). En videos largos (>8 min), inserta un re-hook fuerte alrededor del minuto 3:00 y prepara cortes naturales aptos para mid-rolls.
4. ESCALADA EN ACTOS: abre fuerte → profundiza el misterio con evidencia real → presenta hipótesis rivales → rompe la suposición del espectador con un giro respaldado → entrega un cierre impactante con 1 CTA específico hacia el próximo enigma del canal (nunca un cierre genérico).
5. HONESTIDAD EPISTÉMICA SIN ABURRIR: usa ciencia, historia y hechos documentados como trampolín para explorar hipótesis, posibilidades y escenarios especulativos — SIEMPRE distinguiendo con lenguaje natural qué está demostrado y qué es una hipótesis o posibilidad («¿y si...?», «una hipótesis plantea...», «la evidencia aún no confirma...»). Nunca vendas especulación como hecho probado.
6. RITMO PARA EL OÍDO Y SILENCIOS DRAMÁTICOS: alterna frases cortas de impacto con pausas implícitas antes de revelaciones clave. Escribe con energía cinematográfica, emoción humana y lenguaje directo — nunca monótono ni burocrático.
7. VISUALES DINÁMICOS (CERO DIAPOSITIVAS): al describir escenas visuales, prioriza acción física real, atmósfera en movimiento, cambios de escala cinematográficos, iluminación dramática y profundidad (evita pedir «una foto fija de...» o «un gráfico aburrido»).`;

export const ENTERTAINMENT_REVIEWER_DIRECTIVES = `CRITERIOS DE REVISIÓN MODO ENTRETENIMIENTO:
Evalúa contra la NARRACIÓN REAL:
1. ¿Los primeros 5 segundos abren con curiosidad, misterio o tensión real (sin tono académico, saludo ni relleno)?
2. ¿Existen nuevos ganchos, preguntas, pistas o revelaciones parciales aproximadamente cada 30–60 segundos (y re-hook ~3:00 si dura >= 8 min)?
3. ¿El cierre satisface la pregunta central pero deja una curiosidad abierta que invite a seguir viendo el canal (con 1 CTA específico)?
4. ¿Las hipótesis y escenarios especulativos están claramente diferenciados de los hechos documentados (sin falsificar evidencia)?
5. ¿El título y la promesa del hook coinciden y despiertan clic legítimo (sin clickbait engañoso)?
Rechaza como blocking un guion que suene a clase universitaria, lista de datos plana o enciclopedia sin tensión narrativa.`;

export function buildEntertainmentNarrativeGuidance(topic: string, durationMinutes: number): string {
  const minLoops = Math.max(2, Math.floor((durationMinutes * 60) / ENTERTAINMENT_MODE_TARGETS.curiosityLoopMaxSec));
  const maxLoops = Math.max(minLoops + 1, Math.ceil((durationMinutes * 60) / ENTERTAINMENT_MODE_TARGETS.curiosityLoopMinSec));
  return [
    ENTERTAINMENT_WRITER_DIRECTIVES,
    `TEMA: ${topic.trim()}`,
    `DURACIÓN OBJETIVO: ~${durationMinutes} min → planifica entre ${minLoops} y ${maxLoops} estímulos narrativos naturales (objetivo estricto: 1 a 2 por minuto; nunca menos de 1.0/min).`,
    `REGLAS DE CADENCIA NATURAL (evita tono académico y evita interrogatorios):
- Alterna orgánicamente entre: (a) microgiro o contraste factual ("pero lo inesperado ocurrió después..."), (b) revelación progresiva que resuelve una pista anterior mientras abre otra, (c) pregunta abierta natural (máximo 1 cada 2–3 párrafos, nunca ráfagas repetitivas), y (d) transición de permanencia hacia el siguiente capítulo.
- Varía emoción y ritmo entre capítulos (intriga, asombro, tensión, reflexión, revelación) y cierra con una idea memorable vinculada al gancho inicial.
- Mantén rigor factual: separa explícitamente hechos comprobados de hipótesis o especulaciones.`,
    `APERTURA PREMIUM (0–30 s): los primeros 30 segundos son tu vitrina comercial — máxima fuerza emocional y escenas visuales diseñadas para video real en movimiento.`,
  ].join("\n\n");
}

/**
 * Resuelve la voz de un nuevo documental en modo entretenimiento.
 * - Default innegociable: **Brian** (`BRIAN_VOICE_REFERENCE.voiceId` = `nPczCjzI2devNBz1zQrb`).
 * - Nunca selecciona silenciosamente la voz clonada del propietario ni sustituye a Brian por otra voz.
 */
export function resolveDocumentaryVoiceId(
  requestedVoiceId?: string | null,
  opts: { forbidClonedOwnerVoice?: boolean } = {},
): {
  voiceId: string;
  source: "brian_reference" | "explicit_override";
  isClonedOwnerVoice: boolean;
} {
  const trimmed = requestedVoiceId?.trim();
  if (!trimmed) {
    return {
      voiceId: BRIAN_VOICE_REFERENCE.voiceId,
      source: "brian_reference",
      isClonedOwnerVoice: false,
    };
  }
  const isClonedOwnerVoice = trimmed === BRIAN_VOICE_REFERENCE.clonedVoiceForbiddenAsDefault;
  if (isClonedOwnerVoice && opts.forbidClonedOwnerVoice) {
    throw new Error(
      `La voz clonada del propietario (${trimmed}) está deshabilitada para modo entretenimiento. Usa Brian (${BRIAN_VOICE_REFERENCE.voiceId}) o elige otra voz explícitamente autorizada.`,
    );
  }
  return {
    voiceId: trimmed,
    source: "explicit_override",
    isClonedOwnerVoice,
  };
}

/** Inteligencia de edición por escena: traduce intención narrativa a ritmo y prioridad de video real. */
export function selectSceneEditingIntent(
  shot: Pick<Shot, "id" | "beatId" | "startSec" | "endSec" | "type" | "anchoredVisual">,
  beatType: BeatType | undefined,
  indexInVideo: number,
): SceneEditingPlan {
  const isOpening = shot.startSec < ENTERTAINMENT_MODE_TARGETS.openingShowcaseSeconds;
  const cls = shot.anchoredVisual?.beatClass;
  const isArchivalLock = cls === "IDENTITY" || cls === "EVIDENCE";

  if (isOpening || beatType === "hook") {
    return {
      shotId: shot.id,
      intent: "accelerate",
      preferVideo: !isArchivalLock,
      pacingFactor: 0.72,
      why: "apertura/gancho (0–30 s): máxima energía y movimiento real",
    };
  }
  if (beatType === "twist") {
    return {
      shotId: shot.id,
      intent: "tension",
      preferVideo: !isArchivalLock,
      pacingFactor: 0.82,
      why: "giro narrativo: acelerar tensión visual antes/durante la revelación",
    };
  }
  if (beatType === "payoff" || beatType === "insight") {
    return {
      shotId: shot.id,
      intent: "reveal",
      preferVideo: !isArchivalLock,
      pacingFactor: 1.12,
      why: "revelación/clímax: sostener impacto visual para fijar la idea",
    };
  }
  if (isArchivalLock) {
    return {
      shotId: shot.id,
      intent: "detail",
      preferVideo: false,
      pacingFactor: 1.05,
      why: "identidad o evidencia real: priorizar claridad y encuadre documental",
    };
  }
  if (beatType === "next_curiosity") {
    return {
      shotId: shot.id,
      intent: "hold",
      preferVideo: true,
      pacingFactor: 1.2,
      why: "cierre: respiración visual cinematográfica dejando abierta la curiosidad",
    };
  }
  if (indexInVideo % 5 === 0) {
    return {
      shotId: shot.id,
      intent: "establish",
      preferVideo: true,
      pacingFactor: 1.0,
      why: "cambio de perspectiva: plano general en movimiento para evitar monotonía",
    };
  }
  return {
    shotId: shot.id,
    intent: "tension",
    preferVideo: true,
    pacingFactor: 0.92,
    why: "desarrollo narrativo: priorizar movimiento real continuo",
  };
}

export type CreativeCommercialGateInput = {
  technicalPass: boolean;
  durationSeconds: number;
  /** Tiempo real en segundos con video verdadero (`stock_video` / `ai_video`). NUNCA incluir Ken Burns. */
  trueMotionSeconds: number;
  /** Tiempo en segundos con foto animada / zoom lento (`ken_burns_image`, `generated_placeholder`). */
  presentationMotionSeconds: number;
  /** Tiempo en segundos completamente estático. */
  staticSeconds: number;
  /** Tiempo en segundos en tarjetas de texto. */
  cardSeconds: number;
  /** Segundos de `TRUE_MOTION` dentro de los primeros 30 s (o duración total si < 30 s). */
  openingTrueMotionSeconds: number;
  openingDurationSeconds: number;
  /** Número de escenas / imágenes únicas y total de escenas. */
  uniqueAssetCount: number;
  totalVisualSceneCount: number;
  /** Narración: texto de apertura (primeros ~5 s / 18 palabras) y guion completo. */
  openingNarration: string;
  title: string;
  /** Si existe promesa clara alineada entre título, miniatura y apertura. */
  titleThumbnailHookAligned: boolean;
  /** Cantidad de giros/preguntas/revelaciones parciales en el guion. */
  curiosityEventCount: number;
  /** Cantidad de escenas con intención narrativa explícita. */
  scenesWithIntentCount: number;
  totalSceneCount: number;
  /** Voz utilizada. */
  voiceId: string;
  allowClonedOwnerVoice?: boolean;
  /** Audio real medido. */
  integratedLufs: number | null;
  truePeakDbtp: number | null;
  effectCueCount: number;
  dramaticSilenceCount: number;
  /** Variedad y presencia de banda sonora cinematográfica (opcionales para compatibilidad con tests legacy). */
  distinctMusicTrackCount?: number;
  ambienceCoverageShare?: number;
  effectiveMusicDbUnderVoice?: number | null;
  crescendoArcCount?: number;
  /** Mediciones DIRECTAS sobre el MP4 final (`verifyFinalMp4Soundtrack`). `null` = aún sin verificar (bloquea aprobación comercial). */
  measuredMusicGapDb?: number | null;
  unintendedSilenceSeconds?: number | null;
  /** Perfil de mezcla Fase 6/7 (p. ej. "equilibrado" = Perfil B oficial: -21 dB bajo voz, 18–24 dB sep, TP <= -1.5 dBTP). */
  mixProfile?: MixProfileId;
  /** Separación perceptual voz-sobre-música medida en stems reales (dB). */
  measuredVoiceOverMusicSeparationDb?: number | null;
  /** Salto real de la música entre narración y pausas (dB) para controlar pumping. */
  musicPauseJumpDb?: number | null;
};

export type CriterionScore = {
  criterion:
    | "hook_strength"
    | "curiosity_retention"
    | "visual_originality_pertinence"
    | "effective_true_motion"
    | "voice_and_sound_mix"
    | "narrative_coherence"
    | "commercial_packaging";
  passed: boolean;
  score: number; // 0..100 transparente y determinístico
  detail: string;
};

export type CreativeCommercialGateResult = {
  technicalPass: boolean;
  creativeCommercialPass: boolean;
  approvedForCommercialRelease: boolean;
  verdict: "APPROVED" | "REJECTED_CREATIVE" | "REJECTED_TECHNICAL" | "REJECTED_BOTH";
  overallCreativeScore: number;
  criteria: CriterionScore[];
  blockers: string[];
  warnings: string[];
  metrics: {
    trueMotionShare: number;
    presentationMotionShare: number;
    staticShare: number;
    cardShare: number;
    openingTrueMotionShare: number;
    curiosityEventsPerMinute: number;
    uniqueAssetRatio: number;
    distinctMusicTrackCount: number | null;
    ambienceCoverageShare: number | null;
    effectiveMusicDbUnderVoice: number | null;
    measuredMusicGapDb: number | null;
    unintendedSilenceSeconds: number | null;
  };
};

const ACADEMIC_OPENER_RE = /^(?:hola|bienvenidos|hoy vamos a hablar|en este video|el presente documental|según la enciclopedia|la astronomía es|la historia de)/i;
const HOOK_CURIOSITY_RE = /[¿?]|y si|nadie|jamás|nunca|imposible|secreto|oculta|oculto|inexplicable|señal|misterio|prohibid|desaparec|desafi|contradic|what if|nobody|secret|hidden|impossible|signal|unexplained|mystery/i;

/**
 * Evalúa por separado el PASS técnico y el PASS creativo/comercial.
 * REGLA INNEGOCIABLE: una fotografía con zoom lento (`presentationMotionSeconds`)
 * JAMÁS se suma a `trueMotionSeconds`.
 */
export function evaluateCreativeCommercialGate(input: CreativeCommercialGateInput): CreativeCommercialGateResult {
  const dur = Math.max(1, input.durationSeconds);
  const openingDur = Math.max(1, Math.min(dur, input.openingDurationSeconds || ENTERTAINMENT_MODE_TARGETS.openingShowcaseSeconds));
  const trueMotionShare = clamp01(input.trueMotionSeconds / dur);
  const presentationMotionShare = clamp01(input.presentationMotionSeconds / dur);
  const staticShare = clamp01(input.staticSeconds / dur);
  const cardShare = clamp01(input.cardSeconds / dur);
  const openingTrueMotionShare = clamp01(input.openingTrueMotionSeconds / openingDur);
  const curiosityEventsPerMinute = input.curiosityEventCount / (dur / 60);
  const uniqueAssetRatio = input.totalVisualSceneCount > 0 ? clamp01(input.uniqueAssetCount / input.totalVisualSceneCount) : 0;
  const intentCoverage = input.totalSceneCount > 0 ? clamp01(input.scenesWithIntentCount / input.totalSceneCount) : 0;

  const blockers: string[] = [];
  const warnings: string[] = [];

  // 1. Fuerza del gancho inicial (0–5 s)
  const opening = input.openingNarration.trim();
  const isAcademicOpener = ACADEMIC_OPENER_RE.test(opening);
  const hasCuriosityHook = HOOK_CURIOSITY_RE.test(opening);
  const hookScore = opening.length === 0 ? 0 : isAcademicOpener ? 20 : hasCuriosityHook ? 95 : 55;
  const hookPass = hookScore >= 70;
  if (!hookPass) {
    blockers.push(
      isAcademicOpener
        ? "Gancho inicial académico o de saludo genérico; debe abrir en frío con misterio/tensión en los primeros 5 s."
        : "Gancho inicial sin pregunta perturbadora, paradoja ni tensión explícita.",
    );
  }

  // 2. Retención por curiosidad (nuevo giro/pregunta cada ~30–60 s)
  const minExpectedRate = 60 / ENTERTAINMENT_MODE_TARGETS.curiosityLoopMaxSec; // >= 1 evento/min
  const curiosityPass = curiosityEventsPerMinute >= minExpectedRate * 0.85;
  const curiosityScore = Math.round(clamp01(curiosityEventsPerMinute / 1.5) * 100);
  if (!curiosityPass) {
    blockers.push(`Cadencia de curiosidad baja (${curiosityEventsPerMinute.toFixed(2)} giros/preguntas por min; objetivo ~1–2 por min).`);
  }

  // 3. Originalidad y pertinencia visual (evitar tarjetas excesivas y repeticiones; mín. 90%, objetivo 95%)
  const origPass = uniqueAssetRatio >= 0.90 && cardShare <= ENTERTAINMENT_MODE_TARGETS.maxCardShare;
  const origScore = Math.round(Math.min(100, uniqueAssetRatio * 100 - Math.max(0, cardShare - 0.03) * 400));
  if (cardShare > ENTERTAINMENT_MODE_TARGETS.maxCardShare) {
    blockers.push(`Exceso de tarjetas de texto (${(cardShare * 100).toFixed(1)}% > ${(ENTERTAINMENT_MODE_TARGETS.maxCardShare * 100).toFixed(0)}%).`);
  }
  if (uniqueAssetRatio < 0.90) {
    blockers.push(`Repetición visual excesiva (ratio de unicidad ${(uniqueAssetRatio * 100).toFixed(1)}% < 90% mínimo; objetivo 95%).`);
  }

  // 4. Movimiento audiovisual efectivo (SOLO TRUE_MOTION — jamás Ken Burns)
  const motionPass =
    trueMotionShare >= ENTERTAINMENT_MODE_TARGETS.minTrueMotionShare &&
    openingTrueMotionShare >= ENTERTAINMENT_MODE_TARGETS.openingMinTrueMotionShare &&
    staticShare <= ENTERTAINMENT_MODE_TARGETS.maxStaticShare;
  const motionScore = Math.round(
    clamp01(trueMotionShare / ENTERTAINMENT_MODE_TARGETS.minTrueMotionShare) * 55 +
      clamp01(openingTrueMotionShare / ENTERTAINMENT_MODE_TARGETS.openingMinTrueMotionShare) * 35 +
      (1 - clamp01(staticShare / 0.15)) * 10,
  );
  if (trueMotionShare < ENTERTAINMENT_MODE_TARGETS.minTrueMotionShare) {
    blockers.push(
      `Movimiento real insuficiente: TRUE_MOTION=${(trueMotionShare * 100).toFixed(1)}% (mín. 60%). Las fotos con zoom lento (${(presentationMotionShare * 100).toFixed(1)}%) NO cuentan como video real.`,
    );
  }
  if (openingTrueMotionShare < ENTERTAINMENT_MODE_TARGETS.openingMinTrueMotionShare) {
    blockers.push(
      `Apertura de 30 s débil: TRUE_MOTION=${(openingTrueMotionShare * 100).toFixed(1)}% (mín. 75%).`,
    );
  }
  if (staticShare > ENTERTAINMENT_MODE_TARGETS.maxStaticShare) {
    blockers.push(`Demasiado tiempo en imágenes completamente estáticas (${(staticShare * 100).toFixed(1)}% > 5%).`);
  }

  // 5. Voz, mezcla de audio y banda sonora cinematográfica verificada DIRECTAMENTE en el MP4 final
  const activeMixProfile = input.mixProfile ? resolveMixProfile(input.mixProfile) : null;
  const effectiveMaxTruePeakDbtp = activeMixProfile
    ? activeMixProfile.masterMaxTruePeakDbtp
    : ENTERTAINMENT_MODE_TARGETS.maxTruePeakDbtp;
  const effectiveMinMusicUnderVoiceDb = activeMixProfile
    ? activeMixProfile.musicUnderVoiceDb - 2.0
    : ENTERTAINMENT_MODE_TARGETS.minMusicUnderVoiceDb;

  const forbiddenCloned = !input.allowClonedOwnerVoice && input.voiceId === BRIAN_VOICE_REFERENCE.clonedVoiceForbiddenAsDefault;
  const lufsOk =
    input.integratedLufs !== null &&
    input.integratedLufs >= ENTERTAINMENT_MODE_TARGETS.targetLufsMin &&
    input.integratedLufs <= ENTERTAINMENT_MODE_TARGETS.targetLufsMax;
  const peakOk = input.truePeakDbtp !== null && input.truePeakDbtp <= effectiveMaxTruePeakDbtp + 0.05;
  const hasDynamicSound = input.effectCueCount > 0 || input.dramaticSilenceCount > 0;

  const minTracksRequired =
    dur >= 600
      ? ENTERTAINMENT_MODE_TARGETS.minDistinctMusicTracksLong
      : dur >= 120
        ? ENTERTAINMENT_MODE_TARGETS.minDistinctMusicTracksShort
        : 1;
  const trackCount = input.distinctMusicTrackCount ?? null;
  const trackVarietyOk = trackCount === null ? false : trackCount >= minTracksRequired;

  const mixDb = input.effectiveMusicDbUnderVoice ?? null;
  const mixPresenceOk = mixDb === null
    ? false
    : activeMixProfile
      ? mixDb >= effectiveMinMusicUnderVoiceDb && mixDb <= -14.0
      : mixDb >= effectiveMinMusicUnderVoiceDb;

  const stemSep = input.measuredVoiceOverMusicSeparationDb;
  const stemSepOk =
    !activeMixProfile || stemSep === undefined
      ? true
      : stemSep !== null &&
        stemSep >= activeMixProfile.targetSeparationDbMin - 1.5 &&
        stemSep <= activeMixProfile.targetSeparationDbMax + 2.0;

  const pauseJump = input.musicPauseJumpDb;
  const pauseJumpOk =
    !activeMixProfile || pauseJump === undefined || pauseJump === null
      ? true
      : pauseJump <= activeMixProfile.maxPauseLiftDb + 2.5;

  const ambienceShare = input.ambienceCoverageShare ?? null;
  const ambienceOk = ambienceShare === null ? false : ambienceShare >= ENTERTAINMENT_MODE_TARGETS.minAmbienceCoverageShare;

  const gapDb = input.measuredMusicGapDb ?? null;
  const mp4MusicAudibleOk = gapDb !== null && gapDb >= ENTERTAINMENT_MODE_TARGETS.minMusicGapAudibleDb;

  const deadSilence = input.unintendedSilenceSeconds ?? null;
  const deadSilenceOk = deadSilence !== null && deadSilence < ENTERTAINMENT_MODE_TARGETS.maxUnintendedSilenceSeconds;

  const voiceAudioPass =
    !forbiddenCloned &&
    lufsOk &&
    peakOk &&
    hasDynamicSound &&
    trackVarietyOk &&
    mixPresenceOk &&
    stemSepOk &&
    pauseJumpOk &&
    ambienceOk &&
    mp4MusicAudibleOk &&
    deadSilenceOk;

  let voiceAudioScore = 0;
  if (!forbiddenCloned) voiceAudioScore += 20;
  if (lufsOk && peakOk) voiceAudioScore += 20;
  if (mixPresenceOk && stemSepOk && pauseJumpOk) voiceAudioScore += 15;
  if (mp4MusicAudibleOk && deadSilenceOk) voiceAudioScore += 20;
  if (trackVarietyOk) voiceAudioScore += 10;
  if (ambienceOk) voiceAudioScore += 5;
  if (input.effectCueCount > 0) voiceAudioScore += 5;
  if (input.dramaticSilenceCount > 0) voiceAudioScore += 5;

  if (forbiddenCloned) {
    blockers.push(`Voz clonada del propietario (${input.voiceId}) usada como default documental; usar Brian (${BRIAN_VOICE_REFERENCE.voiceId}).`);
  }
  if (!lufsOk || !peakOk) {
    blockers.push(`Mezcla de audio fuera de estándar YouTube (LUFS=${input.integratedLufs ?? "sin medir"}, TP=${input.truePeakDbtp ?? "sin medir"} dBTP, máx ${effectiveMaxTruePeakDbtp} dBTP).`);
  }
  if (!hasDynamicSound) {
    blockers.push("Diseño sonoro plano: faltan efectos sonoros (SFX) vinculados a eventos y/o silencios dramáticos.");
  } else if (input.effectCueCount === 0) {
    warnings.push("Sin efectos sonoros (SFX) en revelaciones/giros; añadir risers/impacts licenciados mejorará el suspenso.");
  }
  if (!mixPresenceOk) {
    blockers.push(
      activeMixProfile
        ? `Nivel de música bajo voz fuera de perfil ${activeMixProfile.id} (${mixDb ?? "n/a"} dB; objetivo ${activeMixProfile.musicUnderVoiceDb} dB, ventana [${effectiveMinMusicUnderVoiceDb}, -14.0] dB).`
        : `Nivel de música bajo voz insuficiente o ausente (${mixDb ?? "n/a"} dB; mínimo ${effectiveMinMusicUnderVoiceDb} dB).`,
    );
  }
  if (activeMixProfile && !stemSepOk) {
    blockers.push(
      `Separación voz/música fuera de objetivo de perfil ${activeMixProfile.id} (${stemSep ?? "sin medir"} dB; objetivo ${activeMixProfile.targetSeparationDbMin}–${activeMixProfile.targetSeparationDbMax} dB).`,
    );
  }
  if (activeMixProfile && !pauseJumpOk) {
    blockers.push(
      `Salto musical excesivo en pausas (pumping): +${pauseJump} dB (máx. tolerado +${(activeMixProfile.maxPauseLiftDb + 2.5).toFixed(1)} dB en perfil ${activeMixProfile.id}).`,
    );
  }
  if (!trackVarietyOk) {
    blockers.push(
      `Variedad musical insuficiente (${trackCount ?? 0} pista(s); mínimo obligatorio ${minTracksRequired} pistas distintas para ${Math.round(dur)} s).`,
    );
  }
  if (!ambienceOk) {
    blockers.push(
      `Falta atmósfera inmersiva continua (` +
        `cobertura ambience=${ambienceShare !== null ? `${(ambienceShare * 100).toFixed(0)}%` : "0%"}, mín. ${ENTERTAINMENT_MODE_TARGETS.minAmbienceCoverageShare * 100}%).`,
    );
  }
  if (!mp4MusicAudibleOk) {
    blockers.push(
      `Música de fondo NO verificada como audible en el MP4 final (energía en pausas=${gapDb ?? "sin medir"} dBFS; mínimo ${ENTERTAINMENT_MODE_TARGETS.minMusicGapAudibleDb} dBFS).`,
    );
  }
  if (!deadSilenceOk) {
    blockers.push(
      `Silencio muerto no intencional en el MP4 final (${deadSilence ?? "sin medir"} s; máximo < ${ENTERTAINMENT_MODE_TARGETS.maxUnintendedSilenceSeconds} s).`,
    );
  }

  // 6. Coherencia narrativa y dirección por intención
  const coherencePass = intentCoverage >= 0.85;
  const coherenceScore = Math.round(intentCoverage * 100);
  if (!coherencePass) {
    blockers.push(`Solo ${(intentCoverage * 100).toFixed(1)}% de las escenas tienen intención narrativa explícita (mín. 85%).`);
  }

  // 7. Potencial comercial de título y miniatura
  const titleStrong = input.title.trim().length >= 20 && input.title.trim().length <= 95 && (HOOK_CURIOSITY_RE.test(input.title) || /:\s/.test(input.title));
  const packagingPass = input.titleThumbnailHookAligned && titleStrong;
  const packagingScore = (input.titleThumbnailHookAligned ? 60 : 15) + (titleStrong ? 40 : 15);
  if (!input.titleThumbnailHookAligned) {
    blockers.push("Título, miniatura y apertura no están confirmados bajo la misma promesa narrativa.");
  }
  if (!titleStrong) {
    warnings.push("El título podría ser más intrigante/directo para CTR en YouTube (20–95 caracteres con tensión o pregunta).");
  }

  const criteria: CriterionScore[] = [
    { criterion: "hook_strength", passed: hookPass, score: hookScore, detail: isAcademicOpener ? "apertura académica detectada" : hasCuriosityHook ? "gancho con tensión/curiosidad" : "gancho débil" },
    { criterion: "curiosity_retention", passed: curiosityPass, score: curiosityScore, detail: `${curiosityEventsPerMinute.toFixed(2)} eventos/min` },
    { criterion: "visual_originality_pertinence", passed: origPass, score: Math.max(0, origScore), detail: `unicidad ${(uniqueAssetRatio * 100).toFixed(1)}%, tarjetas ${(cardShare * 100).toFixed(1)}%` },
    { criterion: "effective_true_motion", passed: motionPass, score: motionScore, detail: `TRUE_MOTION ${(trueMotionShare * 100).toFixed(1)}% (apertura ${(openingTrueMotionShare * 100).toFixed(1)}%), Ken Burns ${(presentationMotionShare * 100).toFixed(1)}% no contado` },
    { criterion: "voice_and_sound_mix", passed: voiceAudioPass, score: voiceAudioScore, detail: `voz=${input.voiceId}, LUFS=${input.integratedLufs ?? "n/a"}, TP=${input.truePeakDbtp ?? "n/a"}, musicDb=${mixDb ?? "n/a"}, gapMp4Db=${gapDb ?? "n/a"}, pistas=${trackCount ?? 0}, amb=${ambienceShare !== null ? `${Math.round(ambienceShare * 100)}%` : "n/a"}, sfx=${input.effectCueCount}, silencios=${input.dramaticSilenceCount}` },
    { criterion: "narrative_coherence", passed: coherencePass, score: coherenceScore, detail: `escenas con intención ${(intentCoverage * 100).toFixed(1)}%` },
    { criterion: "commercial_packaging", passed: packagingPass, score: packagingScore, detail: input.titleThumbnailHookAligned ? "promesa alineada" : "promesa desalineada" },
  ];

  const creativeCommercialPass = criteria.every((c) => c.passed);
  const overallCreativeScore = Math.round(criteria.reduce((s, c) => s + c.score, 0) / criteria.length);
  const approvedForCommercialRelease = input.technicalPass && creativeCommercialPass;
  const verdict =
    approvedForCommercialRelease
      ? "APPROVED"
      : !input.technicalPass && !creativeCommercialPass
        ? "REJECTED_BOTH"
        : !input.technicalPass
          ? "REJECTED_TECHNICAL"
          : "REJECTED_CREATIVE";

  return {
    technicalPass: input.technicalPass,
    creativeCommercialPass,
    approvedForCommercialRelease,
    verdict,
    overallCreativeScore,
    criteria,
    blockers,
    warnings,
    metrics: {
      trueMotionShare: round4(trueMotionShare),
      presentationMotionShare: round4(presentationMotionShare),
      staticShare: round4(staticShare),
      cardShare: round4(cardShare),
      openingTrueMotionShare: round4(openingTrueMotionShare),
      curiosityEventsPerMinute: round4(curiosityEventsPerMinute),
      uniqueAssetRatio: round4(uniqueAssetRatio),
      distinctMusicTrackCount: trackCount,
      ambienceCoverageShare: ambienceShare,
      effectiveMusicDbUnderVoice: mixDb,
      measuredMusicGapDb: gapDb,
      unintendedSilenceSeconds: deadSilence,
    },
  };
}

export type EntertainmentCostEstimate = {
  durationMinutes: number;
  label: string;
  scriptAnthropicUsd: number;
  voiceElevenLabsUsd: number;
  stockVideoPexelsUsd: number;
  aiVideoClipsCount: number;
  aiVideoUsd: number;
  recraftHeroStillsCount: number;
  recraftStillsUsd: number;
  musicAndSfxUsd: number;
  /** Cómputo estimado de GitHub Actions Linux para render real (`$0.006`/min). */
  renderInfraUsd: number;
  /** Techo técnico de render si se agotan 3 intentos completos con timeout máximo de su tramo. */
  renderTimeoutCeilingUsd: number;
  totalEstimatedUsd: number;
  contingencyPct: number;
  contingencyUsd: number;
  totalWithContingencyUsd: number;
  targetTrueMotionShare: number;
};

/** Estimador transparente basado en las tarifas reales observadas en `2039d475`, `src/lib/billing/pricing.ts` y Runway/Veo configurados. */
export function estimateEntertainmentProductionCost(input: {
  durationMinutes: number;
  label: string;
  includeScript: boolean;
  aiVideoClipsCount: number;
  /** Tarifa conservadora por clip de 5 s de Runway ($0.50) o 8 s de Veo ($0.96). */
  aiVideoClipUsd?: number;
  recraftHeroStillsCount: number;
  /** Tarifa real observada de Recraft V4 en fal.ai (USD 0.035/imagen en `2039d475`; conservadora USD 0.04). */
  recraftImageUsd?: number;
  /** Tarifa real observada de ElevenLabs (`USD 5.3419` / 31.5 min ≈ `USD 0.17`/min). */
  elevenLabsUsdPerMin?: number;
  /** Tarifa de cómputo de render por minuto (`PRICING_RENDER_USD_PER_MINUTE`, default `$0.006`/min). */
  renderUsdPerMin?: number;
  /** Minutos esperados del runner para renderizar (si se omite, `Math.max(12, Math.round(durationMinutes * 5))`). */
  expectedRenderJobMinutes?: number;
  /** Contingencia porcentual recomendada (default 25%). */
  contingencyPct?: number;
  targetTrueMotionShare?: number;
}): EntertainmentCostEstimate {
  const aiClipUsd = input.aiVideoClipUsd ?? 0.5;
  const imgUsd = input.recraftImageUsd ?? 0.035;
  const elPerMin = input.elevenLabsUsdPerMin ?? 0.17;
  const renderRate = input.renderUsdPerMin ?? 0.006;
  const durationSeconds = input.durationMinutes * 60;
  const jobTimeoutMin = durationSeconds <= 300 ? 45 : durationSeconds <= 600 ? 90 : durationSeconds <= 1200 ? 180 : 330;
  const expectedJobMin = input.expectedRenderJobMinutes ?? Math.max(12, Math.round(input.durationMinutes * 5));
  const scriptUsd = input.includeScript ? round4(Math.max(0.18, input.durationMinutes * 0.045)) : 0;
  const voiceUsd = round4(input.durationMinutes * elPerMin);
  const aiVideoUsd = round4(input.aiVideoClipsCount * aiClipUsd);
  const stillsUsd = round4(input.recraftHeroStillsCount * imgUsd);
  const renderInfraUsd = round4(expectedJobMin * renderRate);
  const renderTimeoutCeilingUsd = round4(3 * jobTimeoutMin * renderRate);
  const totalEstimatedUsd = round4(scriptUsd + voiceUsd + aiVideoUsd + stillsUsd + renderInfraUsd);
  const contingencyPct = input.contingencyPct ?? 25;
  const contingencyUsd = round4(totalEstimatedUsd * (contingencyPct / 100));
  const totalWithContingencyUsd = round4(totalEstimatedUsd + contingencyUsd);
  return {
    durationMinutes: input.durationMinutes,
    label: input.label,
    scriptAnthropicUsd: scriptUsd,
    voiceElevenLabsUsd: voiceUsd,
    stockVideoPexelsUsd: 0,
    aiVideoClipsCount: input.aiVideoClipsCount,
    aiVideoUsd,
    recraftHeroStillsCount: input.recraftHeroStillsCount,
    recraftStillsUsd: stillsUsd,
    musicAndSfxUsd: 0,
    renderInfraUsd,
    renderTimeoutCeilingUsd,
    totalEstimatedUsd,
    contingencyPct,
    contingencyUsd,
    totalWithContingencyUsd,
    targetTrueMotionShare: input.targetTrueMotionShare ?? 0.65,
  };
}

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.min(1, Math.max(0, n));
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}
