/**
 * ATOMIVID V6 — Modo Entretenimiento & Cine (aditivo sobre V6, cero motores paralelos).
 *
 * Filosofía:
 *   ENTRETENER PRIMERO · INFORMAR COMO COMPLEMENTO · MONETIZAR COMO OBJETIVO COMERCIAL.
 *
 * Qué agrega sin alterar flujos legacy ni planes ya confirmados:
 * 1. Voz oficial de referencia de documentales (`THERMOPYLAE_VOICE_REFERENCE`,
 *    localizada en `DECISIONS.md:362`, `src/lib/video/reel-voices.ts:15` y
 *    `scripts/long-form-voice-meta.ts:3` — "David - Audiobook & Documentary").
 *    Excluye la voz clonada del propietario como default documental.
 * 2. Directrices de guion y revisión orientadas a retención, curiosidad,
 *    tensión, revelaciones cada 30–60 s y alineación título/miniatura/apertura,
 *    manteniendo honestidad epistémica (especulaciones marcadas como hipótesis,
 *    nunca presentadas como hechos demostrados).
 * 3. Inteligencia de edición (`selectSceneEditingIntent`) por intención narrativa.
 * 4. Gate creativo y comercial (`evaluateCreativeCommercialGate`), separado del
 *    gate técnico: un MP4 técnicamente válido NO queda aprobado comercialmente
 *    si parece una presentación de fotos estáticas (`TRUE_MOTION < 60%`).
 * 5. Estimador transparente de costos para muestra de 3 min y producción de 30 min.
 */
import type { BeatType, Shot } from "./types";

/** Voz exacta utilizada en el video de los 300 espartanos / Batalla de las Termópilas (`video-004-thermopylae`). */
export const THERMOPYLAE_VOICE_REFERENCE = {
  voiceId: "cCYjmrGZaI86GUJ7F2Nn",
  label: "David - Audiobook & Documentary",
  sourceRef: "video-004-thermopylae (DECISIONS.md:362, scripts/long-form-voice-meta.ts:3)",
  nativeLanguage: "en",
  modelId: "eleven_multilingual_v2",
  settings: {
    stability: 0.45,
    similarity_boost: 0.75,
    style: 0.2,
    use_speaker_boost: true,
    speed: 1.0,
  },
  /** Voz clonada del propietario: NO usar como voz por defecto en nuevos documentales. */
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
 * Reemplaza el tono enciclopédico/académico por narrativa cinematográfica de misterio y retención,
 * manteniendo rigor epistémico: la ciencia y la historia son punto de partida; las hipótesis
 * y escenarios especulativos se marcan claramente como posibilidades, nunca como hechos.
 */
export const ENTERTAINMENT_WRITER_DIRECTIVES = `MODO ENTRETENIMIENTO Y CINE (PRIORIDAD COMERCIAL DE YOUTUBE):
Objetivo: entretener primero, informar como complemento y maximizar retención, curiosidad, engagement y suscripciones.
NO escribas una clase académica ni una entrada de enciclopedia. Escribe una experiencia cinematográfica que genere emoción, misterio, tensión y sorpresa.

REGLAS NARRATIVAS OBLIGATORIAS:
1. GANCHO 0–5 s: abre en frío con una pregunta perturbadora, paradoja o escena intensa que el espectador NECESITE resolver (ej. «¿Y si la primera señal de una civilización extraterrestre ya hubiera pasado frente a nosotros y nadie hubiera sabido reconocerla?»). Prohibidos saludos, definiciones lentas o introducciones de libro de texto.
2. PROMESA ALINEADA: título, miniatura y primeros 15 segundos responden a la MISMA promesa narrativa.
3. BUCLES DE CURIOSIDAD CADA 30–60 s: introduce una nueva pregunta, pista, contradicción, revelación parcial o cambio de perspectiva aproximadamente cada 30–60 segundos (cuando la historia lo permita), escalando la tensión sin rellenar ni repetir.
4. ESCALADA EN ACTOS: abre fuerte → profundiza el misterio con evidencia real → presenta hipótesis rivales → rompe la suposición del espectador con un giro respaldado → entrega un cierre satisfactorio que deje viva la curiosidad hacia el próximo enigma.
5. HONESTIDAD EPISTÉMICA SIN ABURRIR: usa ciencia, historia y hechos documentados como trampolín para explorar hipótesis, posibilidades y escenarios especulativos — SIEMPRE distinguiendo con lenguaje natural qué está demostrado y qué es una hipótesis o posibilidad («¿y si...?», «una hipótesis plantea...», «la evidencia aún no confirma...»). Nunca vendas especulación como hecho probado.
6. RITMO PARA EL OÍDO: alterna frases cortas de impacto con pausas implícitas antes de revelaciones clave. Escribe con energía cinematográfica, nunca monótona ni burocrática.
7. VISUALES DINÁMICOS: al describir escenas visuales, prioriza acción física real, atmósfera en movimiento, cambios de escala, iluminación dramática y profundidad cinematográfica (evita pedir «una foto fija de...» o «un gráfico aburrido»).`;

export const ENTERTAINMENT_REVIEWER_DIRECTIVES = `CRITERIOS DE REVISIÓN MODO ENTRETENIMIENTO:
Evalúa contra la NARRACIÓN REAL:
1. ¿Los primeros 5 segundos abren con curiosidad, misterio o tensión real (sin tono académico ni relleno)?
2. ¿Existen nuevos ganchos, preguntas, pistas o revelaciones parciales aproximadamente cada 30–60 segundos?
3. ¿El cierre satisface la pregunta central pero deja una curiosidad abierta que invite a seguir viendo el canal?
4. ¿Las hipótesis y escenarios especulativos están claramente diferenciados de los hechos documentados (sin falsificar evidencia)?
5. ¿El título y la promesa del hook coinciden y despiertan clic legítimo (sin clickbait engañoso)?
Rechaza como blocking un guion que suene a clase universitaria, lista de datos plana o enciclopedia sin tensión narrativa.`;

export function buildEntertainmentNarrativeGuidance(topic: string, durationMinutes: number): string {
  const minLoops = Math.max(2, Math.floor((durationMinutes * 60) / ENTERTAINMENT_MODE_TARGETS.curiosityLoopMaxSec));
  const maxLoops = Math.max(minLoops + 1, Math.ceil((durationMinutes * 60) / ENTERTAINMENT_MODE_TARGETS.curiosityLoopMinSec));
  return [
    ENTERTAINMENT_WRITER_DIRECTIVES,
    `TEMA: ${topic.trim()}`,
    `DURACIÓN OBJETIVO: ~${durationMinutes} min → planifica entre ${minLoops} y ${maxLoops} giros/preguntas/revelaciones parciales distribuidos a lo largo del relato (aprox. cada 30–60 s).`,
    `APERTURA PREMIUM (0–30 s): los primeros 30 segundos son tu vitrina comercial — máxima fuerza emocional y escenas visuales diseñadas para video real en movimiento.`,
  ].join("\n\n");
}

/**
 * Resuelve si una voz es válida como voz por defecto de un nuevo documental.
 * Nunca selecciona silenciosamente la voz clonada del propietario.
 */
export function resolveDocumentaryVoiceId(requestedVoiceId?: string | null): {
  voiceId: string;
  source: "thermopylae_reference" | "explicit_override";
  isClonedOwnerVoice: boolean;
} {
  const trimmed = requestedVoiceId?.trim();
  if (!trimmed) {
    return {
      voiceId: THERMOPYLAE_VOICE_REFERENCE.voiceId,
      source: "thermopylae_reference",
      isClonedOwnerVoice: false,
    };
  }
  return {
    voiceId: trimmed,
    source: "explicit_override",
    isClonedOwnerVoice: trimmed === THERMOPYLAE_VOICE_REFERENCE.clonedVoiceForbiddenAsDefault,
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
  if (beatType === "outro") {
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

  // 3. Originalidad y pertinencia visual (evitar tarjetas excesivas y repeticiones)
  const origPass = uniqueAssetRatio >= 0.85 && cardShare <= ENTERTAINMENT_MODE_TARGETS.maxCardShare;
  const origScore = Math.round(Math.min(100, uniqueAssetRatio * 100 - Math.max(0, cardShare - 0.03) * 400));
  if (cardShare > ENTERTAINMENT_MODE_TARGETS.maxCardShare) {
    blockers.push(`Exceso de tarjetas de texto (${(cardShare * 100).toFixed(1)}% > ${(ENTERTAINMENT_MODE_TARGETS.maxCardShare * 100).toFixed(0)}%).`);
  }
  if (uniqueAssetRatio < 0.85) {
    blockers.push(`Repetición visual excesiva (ratio de unicidad ${(uniqueAssetRatio * 100).toFixed(1)}% < 85%).`);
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

  // 5. Voz y mezcla de audio (voz Termópilas/externa, LUFS, SFX y silencios dramáticos)
  const forbiddenCloned = !input.allowClonedOwnerVoice && input.voiceId === THERMOPYLAE_VOICE_REFERENCE.clonedVoiceForbiddenAsDefault;
  const lufsOk =
    input.integratedLufs !== null &&
    input.integratedLufs >= ENTERTAINMENT_MODE_TARGETS.targetLufsMin &&
    input.integratedLufs <= ENTERTAINMENT_MODE_TARGETS.targetLufsMax;
  const peakOk = input.truePeakDbtp !== null && input.truePeakDbtp <= ENTERTAINMENT_MODE_TARGETS.maxTruePeakDbtp;
  const hasDynamicSound = input.effectCueCount > 0 || input.dramaticSilenceCount > 0;
  const voiceAudioPass = !forbiddenCloned && lufsOk && peakOk && hasDynamicSound;
  let voiceAudioScore = 0;
  if (!forbiddenCloned) voiceAudioScore += 30;
  if (lufsOk && peakOk) voiceAudioScore += 35;
  if (input.effectCueCount > 0) voiceAudioScore += 20;
  if (input.dramaticSilenceCount > 0) voiceAudioScore += 15;
  if (forbiddenCloned) {
    blockers.push(`Voz clonada del propietario (${input.voiceId}) usada como default documental; usar referencia Termópilas (${THERMOPYLAE_VOICE_REFERENCE.voiceId}).`);
  }
  if (!lufsOk || !peakOk) {
    blockers.push(`Mezcla de audio fuera de estándar YouTube (LUFS=${input.integratedLufs ?? "sin medir"}, TP=${input.truePeakDbtp ?? "sin medir"} dBTP).`);
  }
  if (!hasDynamicSound) {
    blockers.push("Diseño sonoro plano: faltan efectos sonoros (SFX) vinculados a eventos y/o silencios dramáticos.");
  } else if (input.effectCueCount === 0) {
    warnings.push("Sin efectos sonoros (SFX) en revelaciones/giros; añadir risers/impacts licenciados mejorará el suspenso.");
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
    { criterion: "voice_and_sound_mix", passed: voiceAudioPass, score: voiceAudioScore, detail: `voz=${input.voiceId}, LUFS=${input.integratedLufs ?? "n/a"}, TP=${input.truePeakDbtp ?? "n/a"}, sfx=${input.effectCueCount}, silencios=${input.dramaticSilenceCount}` },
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
  renderInfraUsd: number;
  totalEstimatedUsd: number;
  targetTrueMotionShare: number;
};

/** Estimador transparente basado en las tarifas reales observadas en `2039d475` y Runway/Veo configurados. */
export function estimateEntertainmentProductionCost(input: {
  durationMinutes: number;
  label: string;
  includeScript: boolean;
  aiVideoClipsCount: number;
  /** Tarifa conservadora por clip de 5 s de Runway/Veo (USD). */
  aiVideoClipUsd?: number;
  recraftHeroStillsCount: number;
  /** Tarifa real observada de Recraft V4 en fal.ai (USD 0.035/imagen en `2039d475`). */
  recraftImageUsd?: number;
  /** Tarifa real observada de ElevenLabs (`USD 5.3419` / 31.5 min ≈ `USD 0.17`/min). */
  elevenLabsUsdPerMin?: number;
  /** Estimado de Anthropic por minuto (~`USD 1.30` / 30 min = `USD 0.043`/min; mín. `USD 0.18` para muestra corta). */
  targetTrueMotionShare?: number;
}): EntertainmentCostEstimate {
  const aiClipUsd = input.aiVideoClipUsd ?? 0.5;
  const imgUsd = input.recraftImageUsd ?? 0.035;
  const elPerMin = input.elevenLabsUsdPerMin ?? 0.17;
  const scriptUsd = input.includeScript ? round4(Math.max(0.18, input.durationMinutes * 0.045)) : 0;
  const voiceUsd = round4(input.durationMinutes * elPerMin);
  const aiVideoUsd = round4(input.aiVideoClipsCount * aiClipUsd);
  const stillsUsd = round4(input.recraftHeroStillsCount * imgUsd);
  const totalEstimatedUsd = round4(scriptUsd + voiceUsd + aiVideoUsd + stillsUsd);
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
    renderInfraUsd: 0,
    totalEstimatedUsd,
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
