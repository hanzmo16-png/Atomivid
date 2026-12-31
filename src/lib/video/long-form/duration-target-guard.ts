/**
 * Control estricto de duración objetivo para el motor comercial Long Form.
 *
 * A diferencia de un simple registro informativo en el informe final, esta
 * utilidad permite:
 *  - Exigir un rango cerrado (p. ej. 24:30–25:30 para 25 min, o ±2 % por defecto).
 *  - Calcular exactamente cuántas palabras faltan según el ritmo REAL medido de
 *    la voz (`actualWords / measuredSeconds`), para solicitar una ampliación
 *    editorial inteligente (nunca silencios, freezes, repeticiones ni ralentización).
 *  - Garantizar que los capítulos nuevos encajen dentro del presupuesto restante.
 */

export type DurationTargetSpec = {
  targetSeconds: number;
  minSeconds: number;
  maxSeconds: number;
};

export type DurationEvaluationResult = {
  status: "within_tolerance" | "too_short" | "too_long";
  targetSeconds: number;
  measuredSeconds: number;
  minSeconds: number;
  maxSeconds: number;
  deltaSeconds: number;
  observedWordsPerMinute: number;
  /** Palabras adicionales recomendadas para alcanzar el punto medio del objetivo. */
  recommendedAdditionalWords: number;
  /** Capítulos de ampliación editorial sugeridos (0 si ya cumple o sobra). */
  recommendedExpansionBeats: number;
};

/** Velocidades reales medidas en producción (palabras/minuto). */
export const CALIBRATED_WPM_BY_VOICE: Record<string, number> = {
  // Brian (nPczCjzI2devNBz1zQrb), español latino documental: 3,140 palabras / 1,345.55 s = 140.0 WPM
  "nPczCjzI2devNBz1zQrb:es": 140,
  "default:es": 145,
  "default:en": 150,
};

/** Obtiene WPM calibrado para voz + idioma, evitando guiones cortos por sobreestimar velocidad. */
export function getCalibratedWordsPerMinute(voiceId: string | null | undefined, language = "es"): number {
  const lang = language === "en" ? "en" : "es";
  if (voiceId && CALIBRATED_WPM_BY_VOICE[`${voiceId}:${lang}`]) {
    return CALIBRATED_WPM_BY_VOICE[`${voiceId}:${lang}`];
  }
  return CALIBRATED_WPM_BY_VOICE[`default:${lang}`] ?? 140;
}

/** Calcula el rango permitido en segundos (tolerancia por defecto: ±2 % o ±30 s mínimo). */
export function buildDurationTargetSpec(targetMinutes: number, toleranceSeconds?: number): DurationTargetSpec {
  const targetSeconds = Math.round(targetMinutes * 60);
  const tol = typeof toleranceSeconds === "number" && toleranceSeconds > 0
    ? toleranceSeconds
    : Math.max(30, Math.round(targetSeconds * 0.02));
  return {
    targetSeconds,
    minSeconds: Math.max(60, targetSeconds - tol),
    maxSeconds: targetSeconds + tol,
  };
}

/** Tolerancia comercial porcentual (±3 % por defecto → 29:06–30:54 para 30 min). */
export function buildStrictPercentDurationSpec(targetMinutes: number, toleranceRatio = 0.03): DurationTargetSpec {
  const targetSeconds = Math.round(targetMinutes * 60);
  const tol = Math.round(targetSeconds * toleranceRatio);
  return {
    targetSeconds,
    minSeconds: Math.max(60, targetSeconds - tol),
    maxSeconds: targetSeconds + tol,
  };
}

/**
 * Evalúa la duración real medida de la narración frente al objetivo y calcula
 * la ampliación editorial exacta usando la cadencia real de la voz (WPM).
 */
export function evaluateStrictNarrationDuration(params: {
  measuredSeconds: number;
  totalWords: number;
  spec: DurationTargetSpec;
  defaultWordsPerMinute?: number;
}): DurationEvaluationResult {
  const { measuredSeconds, totalWords, spec } = params;
  const fallbackWpm = params.defaultWordsPerMinute ?? 140;
  const safeMeasured = Number.isFinite(measuredSeconds) && measuredSeconds > 0 ? measuredSeconds : 0;
  const safeWords = Number.isFinite(totalWords) && totalWords > 0 ? totalWords : 0;

  const observedWordsPerMinute = safeMeasured > 0 && safeWords > 0
    ? Math.round((safeWords / (safeMeasured / 60)) * 10) / 10
    : fallbackWpm;

  const deltaSeconds = Math.round((safeMeasured - spec.targetSeconds) * 100) / 100;

  if (safeMeasured < spec.minSeconds) {
    const deficitSeconds = spec.targetSeconds - safeMeasured;
    const recommendedAdditionalWords = Math.max(
      1,
      Math.ceil((deficitSeconds / 60) * observedWordsPerMinute),
    );
    const recommendedExpansionBeats = Math.max(1, Math.ceil(recommendedAdditionalWords / 320));
    return {
      status: "too_short",
      targetSeconds: spec.targetSeconds,
      measuredSeconds: safeMeasured,
      minSeconds: spec.minSeconds,
      maxSeconds: spec.maxSeconds,
      deltaSeconds,
      observedWordsPerMinute,
      recommendedAdditionalWords,
      recommendedExpansionBeats,
    };
  }

  if (safeMeasured > spec.maxSeconds) {
    return {
      status: "too_long",
      targetSeconds: spec.targetSeconds,
      measuredSeconds: safeMeasured,
      minSeconds: spec.minSeconds,
      maxSeconds: spec.maxSeconds,
      deltaSeconds,
      observedWordsPerMinute,
      recommendedAdditionalWords: 0,
      recommendedExpansionBeats: 0,
    };
  }

  return {
    status: "within_tolerance",
    targetSeconds: spec.targetSeconds,
    measuredSeconds: safeMeasured,
    minSeconds: spec.minSeconds,
    maxSeconds: spec.maxSeconds,
    deltaSeconds,
    observedWordsPerMinute,
    recommendedAdditionalWords: 0,
    recommendedExpansionBeats: 0,
  };
}

/**
 * Decide si una ampliación editorial cabe dentro del presupuesto restante antes
 * de llamar a Gemini o ElevenLabs. Nunca autoriza gastar por encima del techo.
 */
export function canAffordEditorialExpansion(params: {
  additionalWords: number;
  remainingBudgetUsd: number;
  charsPerWord?: number;
  elevenUsdPer1kChars?: number;
  geminiOverheadUsd?: number;
}): { allowed: boolean; estimatedUsd: number; reason: string } {
  const charsPerWord = params.charsPerWord ?? 6.2;
  const usdPer1k = params.elevenUsdPer1kChars ?? 0.2;
  const geminiOverhead = params.geminiOverheadUsd ?? 0.05;
  const estimatedChars = Math.ceil(Math.max(0, params.additionalWords) * charsPerWord);
  const estimatedUsd = Math.round(((estimatedChars / 1000) * usdPer1k + geminiOverhead) * 10000) / 10000;

  if (params.remainingBudgetUsd + 1e-6 < estimatedUsd) {
    return {
      allowed: false,
      estimatedUsd,
      reason: `Presupuesto restante insuficiente ($${params.remainingBudgetUsd.toFixed(4)} < $${estimatedUsd.toFixed(4)}) para ampliar ${params.additionalWords} palabras.`,
    };
  }

  return {
    allowed: true,
    estimatedUsd,
    reason: "Ampliación editorial dentro del presupuesto autorizado.",
  };
}
