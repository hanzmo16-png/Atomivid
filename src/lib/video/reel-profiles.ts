/**
 * ATOMIVID — Oferta comercial diferenciada de Reels: MOTION STUDIO vs CINEMA ULTRA.
 *
 * Módulo PURO de catálogo, estimación de costos reales por duración y propuesta de
 * sistema de créditos/tarifas diferenciadas para revisión y aprobación de dirección.
 *
 * IMPORTANTE:
 * - NO modifica `PLAN_CONFIGS`, precios de Stripe ni `REEL_MAX_PROVIDER_SPEND_USD`.
 * - Las tarifas comerciales definitivas permanecen sin cambios hasta aprobación expresa
 *   de dirección (`pricingStatus: "proposal_pending_approval"`).
 * - Los costos unitarios reflejan mediciones reales observadas en producción:
 *     * Motion Studio 30 s (V4 b6887980): USD 0.4261
 *     * Cinema Ultra 30 s (V7 run 52582878628): USD 5.5124
 */

export const REEL_PRODUCTION_PROFILE_IDS = ["motion_studio", "cinema_ultra"] as const;
export type ReelProductionProfileId = (typeof REEL_PRODUCTION_PROFILE_IDS)[number];

export const REEL_SUPPORTED_DURATIONS = [15, 30, 60, 90] as const;

export type ReelProfileDefinition = {
  id: ReelProductionProfileId;
  name: string;
  tagline: string;
  badge: string;
  summary: string;
  highlights: string[];
  engineLabel: string;
  sampleUrl: string;
  sampleMeta: {
    label: string;
    durationSeconds: number;
    measuredCostUsd: number;
    referenceId: string;
  };
  /** Tarifa base propuesta en créditos por cada bloque de 15 segundos (pendiente de aprobación). */
  proposedCreditsPer15s: number;
  /** Margen bruto neto objetivo (tras comisión Stripe) para calcular el precio mínimo sugerido. */
  targetNetMarginPct: number;
  /** false = pendiente de activación comercial/tarifaria definitiva; nunca se cobra sin aprobación. */
  commercialPricingApproved: boolean;
};

export const REEL_PROFILES: Record<ReelProductionProfileId, ReelProfileDefinition> = {
  motion_studio: {
    id: "motion_studio",
    name: "MOTION STUDIO",
    tagline: "Imágenes IA cinematográficas con dirección de cámara",
    badge: "Calidad Pro · Eficiente",
    summary:
      "Producción profesional mediante imágenes generadas por IA de alta definición, movimientos de cámara (zoom, paneo, parallax y profundidad), transiciones fluidas, narración de estudio y subtítulos dinámicos.",
    highlights: [
      "Imágenes IA 9:16 de alta definición por escena (Recraft V4)",
      "Movimientos de cámara: zoom, paneo, parallax y profundidad",
      "Transiciones cinematográficas y ritmo editorial limpio",
      "Narración profesional (Brian o voz elegida) y subtítulos dinámicos",
      "Música curada y masterizado de audio a -16 LUFS",
    ],
    engineLabel: "Recraft V4 + Dirección de Cámara Remotion",
    sampleUrl: "/api/reel/sample/motion_studio",
    sampleMeta: {
      label: "Muestra real · 30.1 s · 8 escenas",
      durationSeconds: 30.058,
      measuredCostUsd: 0.4261,
      referenceId: "b6887980-0699-4470-bba0-a5b0f6fdf2fe",
    },
    proposedCreditsPer15s: 1,
    targetNetMarginPct: 60,
    commercialPricingApproved: false,
  },
  cinema_ultra: {
    id: "cinema_ultra",
    name: "CINEMA ULTRA",
    tagline: "Secuencias reales de video IA y diseño sonoro inmersivo",
    badge: "Estándar Máximo · Aprobado V7",
    summary:
      "Nuestro máximo estándar cinematográfico basado en el V7 aprobado por dirección: secuencias reales de video generadas por IA con Runway Gen-4.5 y Veo 3.1 Fast, acción física en cada plano, edición rápida de tráiler y audio ambiental nativo.",
    highlights: [
      "Video IA real Text-to-Video: Runway Gen-4.5 + Google Veo 3.1 Fast",
      "Acción física convincente dentro de cada toma (sin fotos animadas)",
      "Edición cinematográfica rápida estilo tráiler (14 cortes por 30 s)",
      "Audio ambiental nativo de Veo sincronizado bajo narración y música",
      "Narración profesional, subtítulos dinámicos y masterizado -16 LUFS",
    ],
    engineLabel: "Runway Gen-4.5 + Veo 3.1 Fast (Audio Nativo) · V7",
    sampleUrl: "/api/reel/sample/cinema_ultra",
    sampleMeta: {
      label: "Muestra real V7 · 30.1 s · 14 cortes",
      durationSeconds: 30.059,
      measuredCostUsd: 5.5124,
      referenceId: "v7-cinematic-pilot/final/reel-v7-cinematic.mp4",
    },
    proposedCreditsPer15s: 6,
    targetNetMarginPct: 60,
    commercialPricingApproved: false,
  },
};

export const REEL_PROFILE_ORDER: readonly ReelProductionProfileId[] = ["motion_studio", "cinema_ultra"];

/** Tarifas unitarias reales verificadas (dic 2026). */
export const REEL_PROFILE_UNIT_COSTS = {
  elevenLabsUsdPer1kChars: 0.20,
  charsPerSecond: 15.4, // 462 chars / 30 s observados en V7 con Brian
  recraftUsdPerImage: 0.04, // Recraft V4 standard
  runwayGen45UsdPerSecond: 0.12, // Runway API 12 créditos/s
  veo31FastAudioUsdPerSecond: 0.15, // Runway API 15 créditos/s (con audio nativo)
  geminiScriptUsdPer30s: 0.004,
  geminiVisionAuditUsdPer30s: 0.02,
  renderInfraUsdPer30s: 0.015,
  retryBufferPct: 0.10,
  stripePercentFee: 0.029,
  stripeFixedFeeUsd: 0.30,
  cinemaOversampleRatio: 4 / 3, // 40 s brutos para 30 s finales (14 cortes sin solape)
  cinemaVeoShare: 0.5, // 50% Veo 3.1 Fast (audio nativo) + 50% Runway Gen-4.5
} as const;

export type ReelProfileQuote = {
  profileId: ReelProductionProfileId;
  durationSeconds: number;
  /** Cantidad estimada de activos visuales principales (imágenes IA o cortes de tráiler). */
  visualAssetCount: number;
  visualAssetLabel: string;
  /** Segundos brutos de video IA generados (0 en Motion Studio). */
  rawVideoSeconds: number;
  /** Desglose COGS estimado en USD (sin incluir margen comercial). */
  breakdown: {
    visualsUsd: number;
    voiceUsd: number;
    scriptAndAuditUsd: number;
    renderInfraUsd: number;
    subtotalUsd: number;
    retryBufferUsd: number;
  };
  /** Costo total estimado sin buffer de contingencia. */
  estimatedBaseCostUsd: number;
  /** Costo total estimado con buffer de contingencia del 10% (protección de rentabilidad). */
  estimatedSafeCostUsd: number;
  /** Créditos diferenciados propuestos (pendiente de aprobación de dirección). */
  proposedCredits: number;
  /** Precio retail mínimo sugerido (USD) para cubrir Stripe + COGS seguro y alcanzar el margen neto objetivo. */
  suggestedMinRetailUsd: number;
  /** Margen neto estimado (%) al precio retail mínimo sugerido. */
  projectedNetMarginPct: number;
  /** Estado explícito: nunca altera tarifas definitivas hasta aprobación expresa. */
  pricingStatus: "proposal_pending_approval";
};

const round2 = (n: number) => Math.round(n * 100) / 100;
const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

export function isReelProductionProfileId(value: unknown): value is ReelProductionProfileId {
  return typeof value === "string" && (REEL_PRODUCTION_PROFILE_IDS as readonly string[]).includes(value);
}

/**
 * Calcula costos reales, créditos propuestos y precio mínimo rentable para un perfil y duración.
 * Función pura y de solo lectura: jamás muta precios de Stripe ni planes vigentes.
 */
export function estimateReelProfileQuote(
  profileId: ReelProductionProfileId,
  rawDurationSeconds: number,
  options?: { targetNetMarginPct?: number },
): ReelProfileQuote {
  const profile = REEL_PROFILES[profileId];
  const durationSeconds = Math.max(10, Math.min(180, Math.round(Number(rawDurationSeconds) || 30)));
  const scale = durationSeconds / 30;
  const u = REEL_PROFILE_UNIT_COSTS;

  const estimatedChars = Math.round(durationSeconds * u.charsPerSecond);
  const voiceUsd = round4((estimatedChars / 1000) * u.elevenLabsUsdPer1kChars);
  const scriptAndAuditUsd = round4((u.geminiScriptUsdPer30s + u.geminiVisionAuditUsdPer30s) * Math.max(0.75, scale));
  const renderInfraUsd = round4(u.renderInfraUsdPer30s * Math.max(0.75, scale));

  let visualAssetCount: number;
  let visualAssetLabel: string;
  let rawVideoSeconds = 0;
  let visualsUsd: number;

  if (profileId === "motion_studio") {
    // ~1 imagen IA de alta calidad cada 3.75 s (4 @ 15s, 8 @ 30s, 16 @ 60s, 24 @ 90s).
    visualAssetCount = Math.max(4, Math.round(durationSeconds / 3.75));
    visualAssetLabel = `${visualAssetCount} imágenes IA`;
    visualsUsd = round4(visualAssetCount * u.recraftUsdPerImage);
  } else {
    // Estándar V7: ~1.33x de metraje bruto T2V (40 s por cada 30 s) repartido 50/50 Veo 3.1 Fast / Gen-4.5.
    rawVideoSeconds = Math.round(durationSeconds * u.cinemaOversampleRatio);
    const veoSeconds = Math.round(rawVideoSeconds * u.cinemaVeoShare);
    const gen45Seconds = Math.max(0, rawVideoSeconds - veoSeconds);
    visualsUsd = round4(
      veoSeconds * u.veo31FastAudioUsdPerSecond + gen45Seconds * u.runwayGen45UsdPerSecond,
    );
    // ~14 cortes de tráiler por cada 30 s (7 @ 15s, 14 @ 30s, 28 @ 60s, 42 @ 90s).
    visualAssetCount = Math.max(6, Math.round((durationSeconds / 30) * 14));
    visualAssetLabel = `${visualAssetCount} cortes · ${rawVideoSeconds}s video IA`;
  }

  const subtotalUsd = round4(visualsUsd + voiceUsd + scriptAndAuditUsd + renderInfraUsd);
  const retryBufferUsd = round4(subtotalUsd * u.retryBufferPct);
  const estimatedSafeCostUsd = round4(subtotalUsd + retryBufferUsd);

  const proposedCredits = Math.max(1, Math.ceil((durationSeconds / 15) * profile.proposedCreditsPer15s));
  const targetMargin = Math.max(0.2, Math.min(0.85, (options?.targetNetMarginPct ?? profile.targetNetMarginPct) / 100));

  // Precio P tal que: P * (1 - stripe%) - stripeFixed - safeCost >= targetMargin * P
  // => P = (safeCost + stripeFixed) / (1 - stripe% - targetMargin)
  const rawMinRetail = (estimatedSafeCostUsd + u.stripeFixedFeeUsd) / (1 - u.stripePercentFee - targetMargin);
  const suggestedMinRetailUsd = round2(rawMinRetail);
  const stripeFee = suggestedMinRetailUsd * u.stripePercentFee + u.stripeFixedFeeUsd;
  const netProfit = suggestedMinRetailUsd - stripeFee - estimatedSafeCostUsd;
  const projectedNetMarginPct = round2((netProfit / suggestedMinRetailUsd) * 100);

  return {
    profileId,
    durationSeconds,
    visualAssetCount,
    visualAssetLabel,
    rawVideoSeconds,
    breakdown: {
      visualsUsd,
      voiceUsd,
      scriptAndAuditUsd,
      renderInfraUsd,
      subtotalUsd,
      retryBufferUsd,
    },
    estimatedBaseCostUsd: subtotalUsd,
    estimatedSafeCostUsd,
    proposedCredits,
    suggestedMinRetailUsd,
    projectedNetMarginPct,
    pricingStatus: "proposal_pending_approval",
  };
}

/** Tabla comparativa completa de propuestas para dirección (15s / 30s / 60s / 90s). */
export function buildReelPricingProposalMatrix() {
  return REEL_SUPPORTED_DURATIONS.map((durationSeconds) => ({
    durationSeconds,
    motion_studio: estimateReelProfileQuote("motion_studio", durationSeconds),
    cinema_ultra: estimateReelProfileQuote("cinema_ultra", durationSeconds),
  }));
}
