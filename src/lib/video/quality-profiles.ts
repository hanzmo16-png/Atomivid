/**
 * ATOMIVID — Catálogo comercial universal y matriz de rentabilidad.
 *
 * Unifica los EXACTAMENTE DOS perfiles de producción aprobados por dirección en los
 * tres productos visuales de la plataforma:
 *   1. `reels`         — Reels y Shorts (9:16, 15s / 30s / 60s / 90s)
 *   2. `long_form`     — YouTube Long Form (16:9, 5 / 10 / 20 / 30 min; distribución estratégica)
 *   3. `video_podcast` — Video Podcast (16:9, 5 / 10 / 20 / 30 min; preserva avatares y minutos de presentador)
 *
 * Audio Podcast conserva su flujo exclusivamente sonoro y queda fuera de este selector.
 *
 * SEGURIDAD COMERCIAL:
 * - Módulo puro de solo lectura: NO altera `PLAN_CONFIGS`, precios de Stripe ni topes de gasto.
 * - `commercialPricingApproved: false` en todos los perfiles/productos hasta aprobación expresa de Hans.
 * - `CINEMA ULTRA` jamás consume la misma cuota que `MOTION STUDIO`.
 * - En Long Form (30 min), `CINEMA ULTRA` NO extrapola el costo de un Reel: asigna secuencias
 *   hero generativas (gancho, giros narrativos y clímax) preservando impacto cinematográfico y rentabilidad.
 */

export const QUALITY_PROFILE_IDS = ["motion_studio", "cinema_ultra"] as const;
export type QualityProfileId = (typeof QUALITY_PROFILE_IDS)[number];

export const COMMERCIAL_VISUAL_PRODUCTS = ["reels", "long_form", "video_podcast"] as const;
export type CommercialVisualProductId = (typeof COMMERCIAL_VISUAL_PRODUCTS)[number];

export type UniversalProfileCopy = {
  id: QualityProfileId;
  name: string;
  badge: string;
  tagline: string;
  description: Record<CommercialVisualProductId, string>;
  highlights: Record<CommercialVisualProductId, string[]>;
  engineLabel: Record<CommercialVisualProductId, string>;
  sampleUrl: string;
  sampleCaption: string;
};

export const UNIVERSAL_PROFILES: Record<QualityProfileId, UniversalProfileCopy> = {
  motion_studio: {
    id: "motion_studio",
    name: "MOTION STUDIO",
    badge: "Calidad Pro · Eficiente",
    tagline: "Imágenes IA profesionales, parallax 3D y dirección de cámara",
    description: {
      reels:
        "Producción vertical de alto nivel con imágenes IA por escena, parallax 3D, movimientos de cámara, transiciones dinámicas, narración profesional y subtítulos sincronizados.",
      long_form:
        "Documental 16:9 con motor V6 optimizado: imágenes IA profesionales, parallax y profundidad, movimientos de cámara, música de cinco buses, narración de estudio y subtítulos sincronizados.",
      video_podcast:
        "Episodio visual con avatares y sincronización de voz preservados, acompañado de recursos visuales animados, tarjetas gráficas y transiciones profesionales.",
    },
    highlights: {
      reels: [
        "Imágenes IA profesionales 9:16 por escena (Recraft V4)",
        "Parallax 3D, zoom, paneo y profundidad cinematográfica",
        "Transiciones fluidas y edición dinámica de alto impacto",
        "Narración profesional (Brian o voz elegida) y subtítulos",
        "Masterizado a -16 LUFS con música curada",
      ],
      long_form: [
        "Motor cinematográfico V6 híbrido (FFmpeg + Remotion)",
        "Imágenes IA de alta definición y material documental curado",
        "Parallax 3D, movimientos de cámara y ritmo editorial",
        "Mezcla de cinco buses Perfil D y narración profesional",
        "Entrega Full HD 1920×1080, subtítulos y paquete YouTube",
      ],
      video_podcast: [
        "Avatares y sincronización labial preservados al 100%",
        "Control exacto de minutos de aparición de presentadores",
        "B-roll visual animado con parallax y transiciones limpias",
        "Subtítulos sincronizados y mezcla de voz profesional",
        "Audio Podcast conserva su flujo exclusivamente sonoro",
      ],
    },
    engineLabel: {
      reels: "Recraft V4 + Dirección de Cámara Remotion",
      long_form: "Long Form V6 + Imágenes IA / Parallax 3D",
      video_podcast: "Avatares + Recursos Visuales Animados",
    },
    sampleUrl: "/api/reel/sample/motion_studio",
    sampleCaption: "Muestra real de referencia · V4 b6887980 (30.1 s · USD 0.43)",
  },
  cinema_ultra: {
    id: "cinema_ultra",
    name: "CINEMA ULTRA",
    badge: "Estándar Máximo · Aprobado V7",
    tagline: "Secuencias reales de video IA con acción física y diseño sonoro inmersivo",
    description: {
      reels:
        "Estándar V7 aprobado por dirección: secuencias reales de video Text-to-Video con Runway Gen-4.5 y Veo 3.1 Fast, acción física real, edición rápida de tráiler y audio ambiental nativo.",
      long_form:
        "Documental insignia con distribución inteligente: secuencias reales de video IA (Runway Gen-4.5 + Veo 3.1 Fast) en momentos narrativos clave —apertura, giros de acto y clímax— integradas al motor V6.",
      video_podcast:
        "Episodio premium con avatares y minutos de presentador preservados, enriquecido con secuencias cinematográficas de video IA sincronizadas con los temas clave de la conversación.",
    },
    highlights: {
      reels: [
        "Video IA real: Runway Gen-4.5 + Google Veo 3.1 Fast",
        "Acción y movimiento físico real en cada toma",
        "Edición rápida estilo tráiler (14 cortes por 30 s)",
        "Audio ambiental nativo inmersivo + voz profesional",
        "Estándar máximo cinematográfico aprobado por Hans",
      ],
      long_form: [
        "Secuencias reales de video IA en momentos estratégicos",
        "Distribución inteligente (gancho, actos y clímax) rentable",
        "Runway Gen-4.5, Veo 3.1 Fast y motores compatibles",
        "Diseño sonoro inmersivo y mezcla Perfil D",
        "Full HD 1920×1080 sin extrapolar costos absurdos",
      ],
      video_podcast: [
        "Avatares y sincronización labial intactos",
        "Control configurable de minutos de presentadores",
        "B-roll cinematográfico real de video IA según la charla",
        "Diseño sonoro inmersivo bajo la conversación",
        "Audio Podcast conserva su flujo exclusivamente sonoro",
      ],
    },
    engineLabel: {
      reels: "V7: Runway Gen-4.5 + Veo 3.1 Fast (Audio Nativo)",
      long_form: "V6 + Secuencias Estratégicas Gen-4.5 / Veo 3.1 Fast",
      video_podcast: "Avatares + Secuencias Cinematográficas Gen-4.5 / Veo",
    },
    sampleUrl: "/api/reel/sample/cinema_ultra",
    sampleCaption: "Muestra real de referencia · V7 aprobado (30.1 s · 14 cortes · USD 5.51)",
  },
};

/** Tarifas unitarias reales verificadas (dic 2026) usadas en el cálculo integral de COGS. */
export const COMMERCIAL_UNIT_COSTS = {
  elevenLabsUsdPer1kChars: 0.20,
  charsPerSecond: 15.4,
  recraftUsdPerImage: 0.04,
  runwayGen45UsdPerSecond: 0.12,
  veo31FastAudioUsdPerSecond: 0.15,
  geminiScriptUsdPerMinute: 0.008,
  geminiDirectorAndAuditUsdPerMinute: 0.04,
  renderUsdPerMinuteReels: 0.03,
  renderUsdPerMinuteLongForm: 0.014,
  storageAndEgressUsdPerMinute: 0.004,
  avatarUsdPerMinutePresenter: 0.55, // Referencia conservadora HeyGen/equivalente
  retryBufferPct: 0.10,
  stripePercentFee: 0.029,
  stripeFixedFeeUsd: 0.30,
  targetNetMarginPct: 60,
} as const;

export type UniversalQuote = {
  product: CommercialVisualProductId;
  profileId: QualityProfileId;
  durationSeconds: number;
  presenterMinutes: number;
  aiImageCount: number;
  aiVideoSecondsGenerated: number;
  aiVideoSharePct: number;
  assetSummary: string;
  breakdown: {
    videoGenUsd: number;
    imagesUsd: number;
    voiceUsd: number;
    avatarUsd: number;
    scriptAndAuditUsd: number;
    renderInfraUsd: number;
    storageAndEgressUsd: number;
    subtotalUsd: number;
    retryBufferUsd: number;
    stripeFeeAtSuggestedPriceUsd: number;
  };
  baseCostUsd: number;
  safeCostUsd: number;
  /** Créditos diferenciados propuestos (1 crédito ≈ USD 0.25–0.30 COGS seguro; Cinema Ultra jamás iguala Motion Studio). */
  proposedCredits: number;
  /** Precio retail mínimo sugerido (USD) para cubrir Stripe + COGS seguro y lograr margen neto objetivo. */
  suggestedMinRetailUsd: number;
  projectedNetMarginPct: number;
  commercialPricingApproved: false;
};

const round2 = (n: number) => Math.round(n * 100) / 100;
const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

export function isQualityProfileId(value: unknown): value is QualityProfileId {
  return typeof value === "string" && (QUALITY_PROFILE_IDS as readonly string[]).includes(value);
}

/**
 * Distribución estratégica de segundos brutos de video IA para `CINEMA ULTRA`.
 * Evita la extrapolación ingenua de un Reel a un documental de 30 minutos:
 *   - Reels: 1.33× del runtime (40 s brutos para 30 s finales, 14 cortes).
 *   - Long Form: momentos hero (gancho + giros de acto + clímax):
 *       5 min → 40 s | 10 min → 60 s | 20 min → 90 s | 30 min → 120 s (6.7% del runtime).
 *   - Video Podcast: B-roll cinematográfico en momentos clave de la conversación:
 *       5 min → 15 s | 10 min → 25 s | 20 min → 40 s | 30 min → 60 s.
 */
export function plannedCinemaUltraVideoSeconds(
  product: CommercialVisualProductId,
  durationSeconds: number,
): number {
  const safeSec = Math.max(15, Math.min(3600, Math.round(durationSeconds)));
  if (product === "reels") {
    return Math.round(safeSec * (4 / 3));
  }
  const minutes = safeSec / 60;
  if (product === "long_form") {
    // 25 s base (apertura) + 3.17 s por minuto (giros + clímax), acotado a 180 s máx en 60 min.
    return Math.min(180, Math.max(30, Math.round(25 + minutes * 3.17)));
  }
  // video_podcast: B-roll estratégico durante los segmentos sin presentador en pantalla.
  return Math.min(90, Math.max(15, Math.round(minutes * 2)));
}

/**
 * Calcula el costo integral, créditos propuestos y precio retail mínimo rentable para
 * cualquier combinación de producto, perfil, duración y minutos de presentador.
 */
export function estimateUniversalQuote(input: {
  product: CommercialVisualProductId;
  profileId: QualityProfileId;
  durationSeconds: number;
  presenterMinutes?: number;
  targetNetMarginPct?: number;
}): UniversalQuote {
  const u = COMMERCIAL_UNIT_COSTS;
  const durationSeconds = Math.max(15, Math.min(3600, Math.round(Number(input.durationSeconds) || 30)));
  const minutes = durationSeconds / 60;
  const presenterMinutes = input.product === "video_podcast"
    ? Math.max(0, Math.min(minutes, Number(input.presenterMinutes ?? Math.min(2, minutes * 0.25))))
    : 0;

  const isUltra = input.profileId === "cinema_ultra";
  const aiVideoSecondsGenerated = isUltra
    ? plannedCinemaUltraVideoSeconds(input.product, durationSeconds)
    : 0;

  // Mezcla 50/50 Veo 3.1 Fast (audio nativo, $0.15/s) y Runway Gen-4.5 ($0.12/s).
  const veoSeconds = Math.round(aiVideoSecondsGenerated * 0.5);
  const gen45Seconds = Math.max(0, aiVideoSecondsGenerated - veoSeconds);
  const videoGenUsd = round4(
    veoSeconds * u.veo31FastAudioUsdPerSecond + gen45Seconds * u.runwayGen45UsdPerSecond,
  );

  // Imágenes IA (Recraft V4):
  // - Reels Motion Studio: 1 cada 3.75 s (8 @ 30 s). Reels Cinema Ultra: 0 (100% T2V).
  // - Long Form: ~4.5 imágenes IA por minuto en V6 (mezcla con material documental).
  // - Video Podcast: ~2.5 recursos visuales por minuto en segmentos B-roll.
  let aiImageCount = 0;
  if (input.product === "reels") {
    aiImageCount = isUltra ? 0 : Math.max(4, Math.round(durationSeconds / 3.75));
  } else if (input.product === "long_form") {
    aiImageCount = Math.max(12, Math.round(minutes * 4.5));
  } else {
    const bRollMinutes = Math.max(1, minutes - presenterMinutes);
    aiImageCount = Math.max(4, Math.round(bRollMinutes * 2.5));
  }
  const imagesUsd = round4(aiImageCount * u.recraftUsdPerImage);

  const estimatedChars = Math.round(durationSeconds * u.charsPerSecond);
  const voiceUsd = round4((estimatedChars / 1000) * u.elevenLabsUsdPer1kChars);
  const avatarUsd = round4(presenterMinutes * u.avatarUsdPerMinutePresenter);
  const scriptAndAuditUsd = round4(
    Math.max(0.024, (u.geminiScriptUsdPerMinute + u.geminiDirectorAndAuditUsdPerMinute) * minutes),
  );
  const renderInfraUsd = round4(
    input.product === "reels"
      ? Math.max(0.015, u.renderUsdPerMinuteReels * minutes)
      : Math.max(0.05, u.renderUsdPerMinuteLongForm * minutes),
  );
  const storageAndEgressUsd = round4(Math.max(0.004, u.storageAndEgressUsdPerMinute * minutes));

  const subtotalUsd = round4(
    videoGenUsd + imagesUsd + voiceUsd + avatarUsd + scriptAndAuditUsd + renderInfraUsd + storageAndEgressUsd,
  );
  const retryBufferUsd = round4(subtotalUsd * u.retryBufferPct);
  const safeCostUsd = round4(subtotalUsd + retryBufferUsd);

  const targetMargin = Math.max(0.2, Math.min(0.85, (input.targetNetMarginPct ?? u.targetNetMarginPct) / 100));
  const suggestedMinRetailUsd = round2(
    (safeCostUsd + u.stripeFixedFeeUsd) / (1 - u.stripePercentFee - targetMargin),
  );
  const stripeFeeAtSuggestedPriceUsd = round4(
    suggestedMinRetailUsd * u.stripePercentFee + u.stripeFixedFeeUsd,
  );
  const netProfit = suggestedMinRetailUsd - stripeFeeAtSuggestedPriceUsd - safeCostUsd;
  const projectedNetMarginPct = round2((netProfit / suggestedMinRetailUsd) * 100);

  // Propuesta diferenciada de créditos (anclada al costo real, siempre Cinema Ultra > Motion Studio).
  const proposedCredits = input.product === "reels"
    ? Math.max(1, Math.ceil((durationSeconds / 15) * (isUltra ? 6 : 1)))
    : Math.max(2, Math.ceil(safeCostUsd / 0.50));

  const aiVideoSharePct = isUltra
    ? Math.min(100, round2((aiVideoSecondsGenerated / durationSeconds) * 100))
    : 0;

  let assetSummary: string;
  if (input.product === "reels") {
    const cuts = Math.max(6, Math.round((durationSeconds / 30) * 14));
    assetSummary = isUltra
      ? `${cuts} cortes · ${aiVideoSecondsGenerated}s video IA`
      : `${aiImageCount} imágenes IA · parallax 3D`;
  } else if (input.product === "long_form") {
    assetSummary = isUltra
      ? `${aiVideoSecondsGenerated}s video IA hero + ${aiImageCount} img IA`
      : `${aiImageCount} img IA + V6 híbrido`;
  } else {
    assetSummary = isUltra
      ? `${presenterMinutes.toFixed(1)}m avatar + ${aiVideoSecondsGenerated}s video IA`
      : `${presenterMinutes.toFixed(1)}m avatar + ${aiImageCount} img anim.`;
  }

  return {
    product: input.product,
    profileId: input.profileId,
    durationSeconds,
    presenterMinutes,
    aiImageCount,
    aiVideoSecondsGenerated,
    aiVideoSharePct,
    assetSummary,
    breakdown: {
      videoGenUsd,
      imagesUsd,
      voiceUsd,
      avatarUsd,
      scriptAndAuditUsd,
      renderInfraUsd,
      storageAndEgressUsd,
      subtotalUsd,
      retryBufferUsd,
      stripeFeeAtSuggestedPriceUsd,
    },
    baseCostUsd: subtotalUsd,
    safeCostUsd,
    proposedCredits,
    suggestedMinRetailUsd,
    projectedNetMarginPct,
    commercialPricingApproved: false,
  };
}

/** Matriz comercial completa para revisión ejecutiva (NO activa cobros ni publica tarifas). */
export function buildFullCommercialPricingMatrix() {
  return {
    reels: [15, 30, 60, 90].map((d) => ({
      label: `${d}s`,
      motion_studio: estimateUniversalQuote({ product: "reels", profileId: "motion_studio", durationSeconds: d }),
      cinema_ultra: estimateUniversalQuote({ product: "reels", profileId: "cinema_ultra", durationSeconds: d }),
    })),
    long_form: [300, 600, 1200, 1800].map((d) => ({
      label: `${d / 60} min`,
      motion_studio: estimateUniversalQuote({ product: "long_form", profileId: "motion_studio", durationSeconds: d }),
      cinema_ultra: estimateUniversalQuote({ product: "long_form", profileId: "cinema_ultra", durationSeconds: d }),
    })),
    video_podcast: [300, 600, 1200, 1800].map((d) => ({
      label: `${d / 60} min`,
      motion_studio: estimateUniversalQuote({
        product: "video_podcast",
        profileId: "motion_studio",
        durationSeconds: d,
        presenterMinutes: Math.round((d / 60) * 0.25 * 10) / 10,
      }),
      cinema_ultra: estimateUniversalQuote({
        product: "video_podcast",
        profileId: "cinema_ultra",
        durationSeconds: d,
        presenterMinutes: Math.round((d / 60) * 0.25 * 10) / 10,
      }),
    })),
  };
}
