/**
 * Matriz económica verificable de los 10 formatos comerciales (solo lectura).
 * Separa explícitamente:
 * - observedDeliveredCostUsd: costo real observado en la duración entregada.
 * - targetDurationModeledCostUsd: costo proyectado para la duración comercial completa (fijos + variables + escalonados).
 * - budgetCapUsd: techo presupuestario autorizado (NO equivale a costo medido).
 * - actualInvoicedCostUsd: factura final conciliada cuando existe.
 * - retryContingencyUsd: reserva de contingencia de reintentos.
 *
 * Incluye elegibilidad de créditos por paquete (incluido vs requiere recarga/acumulación).
 * NO modifica precios públicos ni activa cobros.
 */

export type CostBasis =
  | "MEASURED"
  | "ESTIMATED"
  | "MODELED"
  | "BUDGET_CAP"
  | "UNVERIFIED";

export type CommercialPlanKey = "starter" | "creator" | "studio" | "cinema_pack";

export type PlanCreditEligibility =
  | "INCLUDED_IN_PLAN"
  | "REQUIRES_TOPUP_OR_ACCUMULATION";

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

export const STUDIO_USD_PER_CREDIT = 199 / 130; // ~$1.5308
export const TARGET_GROSS_MARGIN_PCT = 65;

export type TenFormatRow = {
  id: string;
  label: string;
  credits: number;
  basis: CostBasis;
  productionRef: string;
  targetDurationMinutes: number;
  deliveredDurationMinutes: number | null;
  observedDeliveredCostUsd: number | null;
  targetDurationModeledCostUsd: number;
  budgetCapUsd: number | null;
  actualInvoicedCostUsd: number | null;
  retryContingencyUsd: number;
  exceedsBudgetCap: boolean;
  budgetCapGapUsd: number;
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
  planIncludedCredits: number;
  basis: CostBasis;
  credits: number;
  creditEligibility: PlanCreditEligibility;
  creditShortage: number;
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

/**
 * Desglose explícito de `yt-30m` separando costos fijos, variables y escalonados:
 * - Observado real (Civilizaciones V2, 22.42 min): USD 23.56
 * - Extrapolación lineal ingenua (23.56 / 22.42 * 30): USD 31.53 (sobreestima fijos)
 * - Modelado fijos+variables a 30 min:
 *     Fijos/escalonados: guion $0.20 + imágenes $1.96 + video IA hero $16.20 + contingencia $2.09 = $20.45
 *     Variables: TTS $4.10 * (30/22.42) = $5.49 + render $0.65 * (30/22.42) = $0.87 = $6.36
 *     Total modelado 30 min: USD 26.81 (+$0.81 vs techo BUDGET_CAP USD 26.00)
 */
export const YT_30M_RECONCILIATION = {
  observedDeliveredMinutes: 22.42,
  observedDeliveredCostUsd: 23.56,
  naiveLinear30MinUsd: r2((23.56 / 22.42) * 30), // 31.53
  fixedAndSteppedUsd: r2(0.2 + 1.96 + 16.2 + 2.09), // 20.45
  variableTts30MinUsd: r2(4.1 * (30 / 22.42)), // 5.49
  variableRender30MinUsd: r2(0.65 * (30 / 22.42)), // 0.87
  targetDurationModeledCostUsd: r2(0.2 + 1.96 + 16.2 + 2.09 + 4.1 * (30 / 22.42) + 0.65 * (30 / 22.42)), // 26.81
  budgetCapUsd: 26.0,
  budgetCapGapUsd: r2(0.2 + 1.96 + 16.2 + 2.09 + 4.1 * (30 / 22.42) + 0.65 * (30 / 22.42) - 26.0), // 0.81
  // Optimización técnica sin pérdida de calidad ni recorte de 30 min:
  // Reutiliza tarifa real de video IA hero verificada en Civ V2 ($14.80 vs techo $16.20, 83.65% movimiento real)
  // + reserva de contingencia 10% sobre base optimizada ($23.32) => $25.65 (margen -$0.35 bajo techo $26.00).
  optimizedAiVideoHeroUsd: 14.8,
  optimizedBase30MinUsd: r2(0.2 + 1.96 + 14.8 + 4.1 * (30 / 22.42) + 0.65 * (30 / 22.42)), // 23.32
  optimizedRetryContingencyUsd: r2((0.2 + 1.96 + 14.8 + 4.1 * (30 / 22.42) + 0.65 * (30 / 22.42)) * 0.1), // 2.33
  optimized30MinModeledCostUsd: r2((0.2 + 1.96 + 14.8 + 4.1 * (30 / 22.42) + 0.65 * (30 / 22.42)) * 1.1), // 25.65
  optimizedHeadroomUnderCapUsd: r2(26.0 - (0.2 + 1.96 + 14.8 + 4.1 * (30 / 22.42) + 0.65 * (30 / 22.42)) * 1.1), // 0.35
} as const;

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
      | "exceedsBudgetCap"
      | "budgetCapGapUsd"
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
      observedDeliveredCostUsd: 5.51,
      targetDurationModeledCostUsd: 5.51,
      budgetCapUsd: 5.8,
      actualInvoicedCostUsd: 5.51,
      retryContingencyUsd: 0.29,
      provenanceNote: "Piloto real V7 Opción B (30.059 s, $5.5124 conciliado).",
      scriptUsd: 0.08, ttsUsd: 0.14, imagesUsd: 0.0, aiVideoUsd: 4.95,
      stockUsd: 0.0, avatarUsd: 0.0, musicUsd: 0.0, renderInfraUsd: 0.05, retryBufferUsd: 0.29,
    },
    {
      id: "reel-60s",
      label: "Reel 60 s (Motion Studio)",
      credits: 4,
      basis: "ESTIMATED",
      productionRef: "unit-rates:elevenlabs+recraft",
      targetDurationMinutes: 1,
      deliveredDurationMinutes: null,
      observedDeliveredCostUsd: null,
      targetDurationModeledCostUsd: 0.95,
      budgetCapUsd: null,
      actualInvoicedCostUsd: null,
      retryContingencyUsd: 0.12,
      provenanceNote: "Estimación por tarifas unitarias (no piloto 60 s ejecutado).",
      scriptUsd: 0.05, ttsUsd: 0.22, imagesUsd: 0.48, aiVideoUsd: 0.0,
      stockUsd: 0.0, avatarUsd: 0.0, musicUsd: 0.0, renderInfraUsd: 0.08, retryBufferUsd: 0.12,
    },
    {
      id: "yt-5m",
      label: "YouTube 5 min (Cinema Ultra)",
      credits: 16,
      basis: "MODELED",
      productionRef: "scaled-from:civilizaciones-v2",
      targetDurationMinutes: 5,
      deliveredDurationMinutes: null,
      observedDeliveredCostUsd: null,
      targetDurationModeledCostUsd: 6.17,
      budgetCapUsd: null,
      actualInvoicedCostUsd: null,
      retryContingencyUsd: 0.56,
      provenanceNote: "Proyección modelada a 5 min.",
      scriptUsd: 0.08, ttsUsd: 0.85, imagesUsd: 0.48, aiVideoUsd: 4.05,
      stockUsd: 0.0, avatarUsd: 0.0, musicUsd: 0.0, renderInfraUsd: 0.15, retryBufferUsd: 0.56,
    },
    {
      id: "yt-10m",
      label: "YouTube 10 min (Cinema Ultra)",
      credits: 28,
      basis: "MODELED",
      productionRef: "scaled-from:civilizaciones-v2",
      targetDurationMinutes: 10,
      deliveredDurationMinutes: null,
      observedDeliveredCostUsd: null,
      targetDurationModeledCostUsd: 12.24,
      budgetCapUsd: null,
      actualInvoicedCostUsd: null,
      retryContingencyUsd: 1.11,
      provenanceNote: "Proyección modelada a 10 min.",
      scriptUsd: 0.12, ttsUsd: 1.7, imagesUsd: 0.96, aiVideoUsd: 8.1,
      stockUsd: 0.0, avatarUsd: 0.0, musicUsd: 0.0, renderInfraUsd: 0.25, retryBufferUsd: 1.11,
    },
    {
      id: "yt-15m",
      label: "YouTube 15 min (Cinema Ultra)",
      credits: 38,
      basis: "MODELED",
      productionRef: "scaled-from:civilizaciones-v2",
      targetDurationMinutes: 15,
      deliveredDurationMinutes: null,
      observedDeliveredCostUsd: null,
      targetDurationModeledCostUsd: 16.64,
      budgetCapUsd: null,
      actualInvoicedCostUsd: null,
      retryContingencyUsd: 1.51,
      provenanceNote: "Proyección modelada a 15 min.",
      scriptUsd: 0.15, ttsUsd: 2.55, imagesUsd: 1.28, aiVideoUsd: 10.8,
      stockUsd: 0.0, avatarUsd: 0.0, musicUsd: 0.0, renderInfraUsd: 0.35, retryBufferUsd: 1.51,
    },
    {
      id: "yt-20m",
      label: "YouTube 20 min (Cinema Ultra)",
      credits: 48,
      basis: "MODELED",
      productionRef: "scaled-from:civilizaciones-v2",
      targetDurationMinutes: 20,
      deliveredDurationMinutes: null,
      observedDeliveredCostUsd: null,
      targetDurationModeledCostUsd: 21.04,
      budgetCapUsd: null,
      actualInvoicedCostUsd: null,
      retryContingencyUsd: 1.91,
      provenanceNote: "Proyección modelada a 20 min.",
      scriptUsd: 0.18, ttsUsd: 3.4, imagesUsd: 1.6, aiVideoUsd: 13.5,
      stockUsd: 0.0, avatarUsd: 0.0, musicUsd: 0.0, renderInfraUsd: 0.45, retryBufferUsd: 1.91,
    },
    {
      id: "yt-25m",
      label: "YouTube 25 min (Extraterrestres V2)",
      credits: 58,
      basis: "BUDGET_CAP",
      productionRef: "run:52779745423 / recovery:52836066809",
      targetDurationMinutes: 25,
      deliveredDurationMinutes: 25.27,
      observedDeliveredCostUsd: null,
      targetDurationModeledCostUsd: 25.64,
      budgetCapUsd: 26.0,
      actualInvoicedCostUsd: null,
      retryContingencyUsd: 2.33,
      provenanceNote: "Entregado 25.27 min (1,516 s, 775.3 MiB) bajo techo USD 26.00; factura final pendiente.",
      scriptUsd: 0.2, ttsUsd: 4.4, imagesUsd: 1.96, aiVideoUsd: 16.2,
      stockUsd: 0.0, avatarUsd: 0.0, musicUsd: 0.0, renderInfraUsd: 0.55, retryBufferUsd: 2.33,
    },
    {
      id: "yt-30m",
      label: "YouTube 30 min (Civilizaciones V2)",
      credits: 65,
      basis: "MEASURED",
      productionRef: "run:52825956314 / delivery:52835914356",
      targetDurationMinutes: 30,
      deliveredDurationMinutes: 22.42,
      observedDeliveredCostUsd: 23.56,
      targetDurationModeledCostUsd: YT_30M_RECONCILIATION.targetDurationModeledCostUsd,
      budgetCapUsd: 26.0,
      actualInvoicedCostUsd: null,
      retryContingencyUsd: 2.09,
      provenanceNote:
        "Observado USD 23.56 a 22.42 min. Modelado fijos+variables a 30 min: USD 26.81 (+$0.81 sobre techo USD 26.00). Lineal ingenuo: USD 31.53.",
      scriptUsd: 0.2, ttsUsd: 4.1, imagesUsd: 1.96, aiVideoUsd: 14.8,
      stockUsd: 0.0, avatarUsd: 0.0, musicUsd: 0.0, renderInfraUsd: 0.65, retryBufferUsd: 1.85,
    },
    {
      id: "audio-podcast-30m",
      label: "Audio Podcast 30 min",
      credits: 10,
      basis: "ESTIMATED",
      productionRef: "unit-rates:elevenlabs+anthropic",
      targetDurationMinutes: 30,
      deliveredDurationMinutes: null,
      observedDeliveredCostUsd: null,
      targetDurationModeledCostUsd: 4.8,
      budgetCapUsd: null,
      actualInvoicedCostUsd: null,
      retryContingencyUsd: 0.4,
      provenanceNote: "Estimación por tarifas unitarias (pendiente producción 30 min medida).",
      scriptUsd: 0.18, ttsUsd: 4.0, imagesUsd: 0.0, aiVideoUsd: 0.0,
      stockUsd: 0.0, avatarUsd: 0.0, musicUsd: 0.0, renderInfraUsd: 0.22, retryBufferUsd: 0.4,
    },
    {
      id: "video-podcast-30m",
      label: "Video Podcast 30 min (5m avatar, CU)",
      credits: 60,
      basis: "ESTIMATED",
      productionRef: "preflight:hans+valeria-moncler",
      targetDurationMinutes: 30,
      deliveredDurationMinutes: null,
      observedDeliveredCostUsd: null,
      targetDurationModeledCostUsd: 28.1,
      budgetCapUsd: 28.1,
      actualInvoicedCostUsd: null,
      retryContingencyUsd: 1.42,
      provenanceNote: "Preflight estimado (5 min HeyGen + 60 s AI B-roll); sin corrida pagada ejecutada.",
      scriptUsd: 0.2, ttsUsd: 4.9, imagesUsd: 1.28, aiVideoUsd: 8.1,
      stockUsd: 0.0, avatarUsd: 11.55, musicUsd: 0.0, renderInfraUsd: 0.65, retryBufferUsd: 1.42,
    },
  ];

  return raw.map((x) => {
    const totalCostUsd = r2(
      x.scriptUsd + x.ttsUsd + x.imagesUsd + x.aiVideoUsd + x.stockUsd +
      x.avatarUsd + x.musicUsd + x.renderInfraUsd + x.retryBufferUsd,
    );
    const commercialPriceUsd = r2(x.credits * STUDIO_USD_PER_CREDIT);
    const stripeFee = commercialPriceUsd * 0.029;
    const netRevenue = commercialPriceUsd - stripeFee;
    const grossMarginUsd = r2(netRevenue - x.targetDurationModeledCostUsd);
    const grossMarginPct = r2((grossMarginUsd / commercialPriceUsd) * 100);
    const gap = x.budgetCapUsd === null ? 0 : r2(x.targetDurationModeledCostUsd - x.budgetCapUsd);
    return {
      ...x,
      totalCostUsd,
      commercialPriceUsd,
      grossMarginUsd,
      grossMarginPct,
      meets65PctTarget: grossMarginPct >= TARGET_GROSS_MARGIN_PCT,
      isLossMaking: grossMarginUsd < 0,
      exceedsBudgetCap: x.budgetCapUsd !== null && x.targetDurationModeledCostUsd > x.budgetCapUsd + 1e-6,
      budgetCapGapUsd: gap > 0 ? gap : 0,
    };
  });
}

/**
 * Rentabilidad cruzada de los 10 formatos en los 4 paquetes comerciales aprobados,
 * evaluando margen sobre el costo MODELADO de duración completa + elegibilidad de créditos.
 */
export function buildMultiPlanFormatMatrix(): MultiPlanFormatRow[] {
  const formats = buildTenFormatMatrix();
  const rows: MultiPlanFormatRow[] = [];

  for (const fmt of formats) {
    const modeledCost = fmt.targetDurationModeledCostUsd;
    for (const plan of APPROVED_PLANS) {
      const commercialPriceUsd = r2(fmt.credits * plan.usdPerCredit);
      const stripeFeeUsd = r2(commercialPriceUsd * 0.029);
      const netRevenueUsd = r2(commercialPriceUsd - stripeFeeUsd);
      const marginAt = (mult: number) =>
        r2(((netRevenueUsd - modeledCost * mult) / commercialPriceUsd) * 100);
      const grossMarginUsd = r2(netRevenueUsd - modeledCost);
      const grossMarginPct = marginAt(1.0);
      const creditShortage = Math.max(0, fmt.credits - plan.credits);
      rows.push({
        formatId: fmt.id,
        planId: plan.id,
        planName: plan.name,
        planIncludedCredits: plan.credits,
        basis: fmt.basis,
        credits: fmt.credits,
        creditEligibility: creditShortage === 0 ? "INCLUDED_IN_PLAN" : "REQUIRES_TOPUP_OR_ACCUMULATION",
        creditShortage,
        totalCostUsd: modeledCost,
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
