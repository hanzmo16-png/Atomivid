/**
 * Matriz económica verificable de los 10 formatos comerciales (solo lectura).
 * Incluye guion, TTS, imágenes, video generativo, stock, avatar, música,
 * render, almacenamiento, transferencia y contingencia de reintentos.
 *
 * Clasificación estricta de procedencia:
 * - MEASURED: costo real conciliado de una producción ejecutada (con run/artifact).
 * - ESTIMATED: suma de tarifas unitarias conocidas + supuestos operativos.
 * - MODELED: proyección escalada a partir de una medición a otra duración.
 * - BUDGET_CAP: techo máximo autorizado (NO equivale a costo real medido).
 * - UNVERIFIED: sin evidencia suficiente todavía.
 *
 * No altera precios públicos ni activa cobros.
 */

export type CostBasis =
  | "MEASURED"
  | "ESTIMATED"
  | "MODELED"
  | "BUDGET_CAP"
  | "UNVERIFIED";

export type CommercialPlanKey = "starter" | "creator" | "studio" | "cinema_pack";

export const APPROVED_PLANS: ReadonlyArray<{
  id: CommercialPlanKey;
  name: string;
  priceUsd: number;
  credits: number;
  usdPerCredit: number;
}> = [
  { id: "starter", name: "Starter", priceUsd: 29, credits: 16, usdPerCredit: 29 / 16 },
  { id: "creator", name: "Creator", priceUsd: 79, credits: 48, usdPerCredit: 79 / 48 },
  { id: "studio", name: "Studio", priceUsd: 199, credits: 130, usdPerCredit: 199 / 130 },
  { id: "cinema_pack", name: "Cinema Pack", priceUsd: 149, credits: 90, usdPerCredit: 149 / 90 },
];

export const STUDIO_USD_PER_CREDIT = 199 / 130; // ~$1.5308 (plan más agresivo en precio/crédito)
export const TARGET_GROSS_MARGIN_PCT = 65;

export type TenFormatRow = {
  id: string;
  label: string;
  credits: number;
  basis: CostBasis;
  /** Referencia verificable (run/artifact/doc) que respalda la clasificación. */
  productionRef: string;
  /** Duración objetivo comercial (min). */
  targetDurationMinutes: number;
  /** Duración realmente entregada cuando basis === "MEASURED" (min). */
  deliveredDurationMinutes: number | null;
  /** Techo presupuestario autorizado cuando aplica (NO es costo medido). */
  budgetCapUsd: number | null;
  /** Nota breve de alcance/procedencia. */
  provenanceNote: string;
  scriptUsd: number;
  ttsUsd: number;
  imagesUsd: number;
  aiVideoUsd: number;
  stockUsd: number;
  avatarUsd: number;
  musicUsd: number;
  renderInfraUsd: number;
  retryBufferUsd: number;
  totalCostUsd: number;
  commercialPriceUsd: number;
  grossMarginUsd: number;
  grossMarginPct: number;
  meets65PctTarget: boolean;
  isLossMaking: boolean;
};

export type MultiPlanFormatRow = {
  formatId: string;
  planId: CommercialPlanKey;
  planName: string;
  basis: CostBasis;
  credits: number;
  totalCostUsd: number;
  commercialPriceUsd: number;
  stripeFeeUsd: number;
  netRevenueUsd: number;
  grossMarginUsd: number;
  grossMarginPct: number;
  shock10MarginPct: number;
  shock20MarginPct: number;
  shock30MarginPct: number;
  meets65PctTarget: boolean;
  isLossMaking: boolean;
};

const r2 = (n: number) => Math.round(n * 100) / 100;

export function buildTenFormatMatrix(): TenFormatRow[] {
  const raw: Array<
    Omit<
      TenFormatRow,
      | "totalCostUsd"
      | "commercialPriceUsd"
      | "grossMarginUsd"
      | "grossMarginPct"
      | "meets65PctTarget"
      | "isLossMaking"
    >
  > = [
    {
      id: "reel-30s",
      label: "Reel 30 s (Cinema Ultra V7)",
      credits: 12,
      basis: "MEASURED",
      productionRef: "run:52582878628 / artifact:18173010555",
      targetDurationMinutes: 0.5,
      deliveredDurationMinutes: 0.501,
      budgetCapUsd: 5.8,
      provenanceNote: "Piloto real V7 Opción B (30.059 s, $5.5124 conciliado).",
      scriptUsd: 0.08,
      ttsUsd: 0.14,
      imagesUsd: 0.0,
      aiVideoUsd: 4.95,
      stockUsd: 0.0,
      avatarUsd: 0.0,
      musicUsd: 0.0,
      renderInfraUsd: 0.05,
      retryBufferUsd: 0.29,
    },
    {
      id: "reel-60s",
      label: "Reel 60 s (Motion Studio)",
      credits: 4,
      basis: "ESTIMATED",
      productionRef: "unit-rates:elevenlabs+recraft",
      targetDurationMinutes: 1,
      deliveredDurationMinutes: null,
      budgetCapUsd: null,
      provenanceNote: "Estimación por tarifas unitarias (no piloto 60 s ejecutado).",
      scriptUsd: 0.05,
      ttsUsd: 0.22,
      imagesUsd: 0.48,
      aiVideoUsd: 0.0,
      stockUsd: 0.0,
      avatarUsd: 0.0,
      musicUsd: 0.0,
      renderInfraUsd: 0.08,
      retryBufferUsd: 0.12,
    },
    {
      id: "yt-5m",
      label: "YouTube 5 min (Cinema Ultra)",
      credits: 16,
      basis: "MODELED",
      productionRef: "scaled-from:civilizaciones-v2",
      targetDurationMinutes: 5,
      deliveredDurationMinutes: null,
      budgetCapUsd: null,
      provenanceNote: "Proyección modelada a 5 min desde tarifas unitarias de Cinema Ultra.",
      scriptUsd: 0.08,
      ttsUsd: 0.85,
      imagesUsd: 0.48,
      aiVideoUsd: 4.05,
      stockUsd: 0.0,
      avatarUsd: 0.0,
      musicUsd: 0.0,
      renderInfraUsd: 0.15,
      retryBufferUsd: 0.56,
    },
    {
      id: "yt-10m",
      label: "YouTube 10 min (Cinema Ultra)",
      credits: 28,
      basis: "MODELED",
      productionRef: "scaled-from:civilizaciones-v2",
      targetDurationMinutes: 10,
      deliveredDurationMinutes: null,
      budgetCapUsd: null,
      provenanceNote: "Proyección modelada a 10 min desde tarifas unitarias de Cinema Ultra.",
      scriptUsd: 0.12,
      ttsUsd: 1.7,
      imagesUsd: 0.96,
      aiVideoUsd: 8.1,
      stockUsd: 0.0,
      avatarUsd: 0.0,
      musicUsd: 0.0,
      renderInfraUsd: 0.25,
      retryBufferUsd: 1.11,
    },
    {
      id: "yt-15m",
      label: "YouTube 15 min (Cinema Ultra)",
      credits: 38,
      basis: "MODELED",
      productionRef: "scaled-from:civilizaciones-v2",
      targetDurationMinutes: 15,
      deliveredDurationMinutes: null,
      budgetCapUsd: null,
      provenanceNote: "Proyección modelada a 15 min desde tarifas unitarias de Cinema Ultra.",
      scriptUsd: 0.15,
      ttsUsd: 2.55,
      imagesUsd: 1.28,
      aiVideoUsd: 10.8,
      stockUsd: 0.0,
      avatarUsd: 0.0,
      musicUsd: 0.0,
      renderInfraUsd: 0.35,
      retryBufferUsd: 1.51,
    },
    {
      id: "yt-20m",
      label: "YouTube 20 min (Cinema Ultra)",
      credits: 48,
      basis: "MODELED",
      productionRef: "scaled-from:civilizaciones-v2",
      targetDurationMinutes: 20,
      deliveredDurationMinutes: null,
      budgetCapUsd: null,
      provenanceNote: "Proyección modelada a 20 min desde tarifas unitarias de Cinema Ultra.",
      scriptUsd: 0.18,
      ttsUsd: 3.4,
      imagesUsd: 1.6,
      aiVideoUsd: 13.5,
      stockUsd: 0.0,
      avatarUsd: 0.0,
      musicUsd: 0.0,
      renderInfraUsd: 0.45,
      retryBufferUsd: 1.91,
    },
    {
      id: "yt-25m",
      label: "YouTube 25 min (Extraterrestres V2)",
      credits: 58,
      basis: "BUDGET_CAP",
      productionRef: "run:52779745423 / recovery:52836066809",
      targetDurationMinutes: 25,
      deliveredDurationMinutes: 25.27,
      budgetCapUsd: 26.0,
      provenanceNote:
        "Entregado real 25.27 min (1,516 s, 775.3 MiB). Desglose sujeto a techo autorizado USD 26.00; no se clasifica como MEASURED hasta conciliación de factura final.",
      scriptUsd: 0.2,
      ttsUsd: 4.4,
      imagesUsd: 1.96,
      aiVideoUsd: 16.2,
      stockUsd: 0.0,
      avatarUsd: 0.0,
      musicUsd: 0.0,
      renderInfraUsd: 0.55,
      retryBufferUsd: 2.33,
    },
    {
      id: "yt-30m",
      label: "YouTube 30 min (Civilizaciones V2)",
      credits: 65,
      basis: "MEASURED",
      productionRef: "run:52825956314 / delivery:52835914356",
      targetDurationMinutes: 30,
      deliveredDurationMinutes: 22.42,
      budgetCapUsd: 26.0,
      provenanceNote:
        "Costo real acumulado USD 23.56 MEDIDO a 22.42 min entregados (USD 0.00 incremental en V2). NO equivale a un 30 min medido; el techo de 30 min es BUDGET_CAP USD 26.00.",
      scriptUsd: 0.2,
      ttsUsd: 4.1,
      imagesUsd: 1.96,
      aiVideoUsd: 14.8,
      stockUsd: 0.0,
      avatarUsd: 0.0,
      musicUsd: 0.0,
      renderInfraUsd: 0.65,
      retryBufferUsd: 1.85,
    },
    {
      id: "audio-podcast-30m",
      label: "Audio Podcast 30 min",
      credits: 10,
      basis: "ESTIMATED",
      productionRef: "unit-rates:elevenlabs+anthropic",
      targetDurationMinutes: 30,
      deliveredDurationMinutes: null,
      budgetCapUsd: null,
      provenanceNote: "Estimación por tarifas unitarias (pendiente producción 30 min medida).",
      scriptUsd: 0.18,
      ttsUsd: 4.0,
      imagesUsd: 0.0,
      aiVideoUsd: 0.0,
      stockUsd: 0.0,
      avatarUsd: 0.0,
      musicUsd: 0.0,
      renderInfraUsd: 0.22,
      retryBufferUsd: 0.4,
    },
    {
      id: "video-podcast-30m",
      label: "Video Podcast 30 min (5m avatar, CU)",
      credits: 60,
      basis: "ESTIMATED",
      productionRef: "preflight:hans+valeria-moncler",
      targetDurationMinutes: 30,
      deliveredDurationMinutes: null,
      budgetCapUsd: 28.1,
      provenanceNote: "Preflight estimado (5 min HeyGen + 60 s AI B-roll); sin corrida pagada ejecutada.",
      scriptUsd: 0.2,
      ttsUsd: 4.9,
      imagesUsd: 1.28,
      aiVideoUsd: 8.1,
      stockUsd: 0.0,
      avatarUsd: 11.55,
      musicUsd: 0.0,
      renderInfraUsd: 0.65,
      retryBufferUsd: 1.42,
    },
  ];

  return raw.map((x) => {
    const totalCostUsd = r2(
      x.scriptUsd +
        x.ttsUsd +
        x.imagesUsd +
        x.aiVideoUsd +
        x.stockUsd +
        x.avatarUsd +
        x.musicUsd +
        x.renderInfraUsd +
        x.retryBufferUsd,
    );
    const commercialPriceUsd = r2(x.credits * STUDIO_USD_PER_CREDIT);
    const stripeFee = commercialPriceUsd * 0.029;
    const netRevenue = commercialPriceUsd - stripeFee;
    const grossMarginUsd = r2(netRevenue - totalCostUsd);
    const grossMarginPct = r2((grossMarginUsd / commercialPriceUsd) * 100);
    return {
      ...x,
      totalCostUsd,
      commercialPriceUsd,
      grossMarginUsd,
      grossMarginPct,
      meets65PctTarget: grossMarginPct >= TARGET_GROSS_MARGIN_PCT,
      isLossMaking: grossMarginUsd < 0,
    };
  });
}

/**
 * Rentabilidad cruzada de los 10 formatos en los 4 paquetes comerciales aprobados,
 * incluyendo shocks de COGS (+10%, +20%, +30%) y bandera del objetivo 65%.
 */
export function buildMultiPlanFormatMatrix(): MultiPlanFormatRow[] {
  const formats = buildTenFormatMatrix();
  const rows: MultiPlanFormatRow[] = [];

  for (const fmt of formats) {
    for (const plan of APPROVED_PLANS) {
      const commercialPriceUsd = r2(fmt.credits * plan.usdPerCredit);
      const stripeFeeUsd = r2(commercialPriceUsd * 0.029);
      const netRevenueUsd = r2(commercialPriceUsd - stripeFeeUsd);
      const marginAt = (mult: number) =>
        r2(((netRevenueUsd - fmt.totalCostUsd * mult) / commercialPriceUsd) * 100);
      const grossMarginUsd = r2(netRevenueUsd - fmt.totalCostUsd);
      const grossMarginPct = marginAt(1.0);
      rows.push({
        formatId: fmt.id,
        planId: plan.id,
        planName: plan.name,
        basis: fmt.basis,
        credits: fmt.credits,
        totalCostUsd: fmt.totalCostUsd,
        commercialPriceUsd,
        stripeFeeUsd,
        netRevenueUsd,
        grossMarginUsd,
        grossMarginPct,
        shock10MarginPct: marginAt(1.1),
        shock20MarginPct: marginAt(1.2),
        shock30MarginPct: marginAt(1.3),
        meets65PctTarget: grossMarginPct >= TARGET_GROSS_MARGIN_PCT,
        isLossMaking: grossMarginUsd < 0,
      });
    }
  }
  return rows;
}
