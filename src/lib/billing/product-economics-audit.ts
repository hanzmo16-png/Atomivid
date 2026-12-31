/**
 * Auditoría de rentabilidad REAL por producto, perfil y duración (solo lectura).
 * NO modifica tarifas públicas ni activa cobros live.
 *
 * Referencia de auditoría: WORST_CASE_COGS_PER_CREDIT = USD 0.5075.
 * Ingreso por crédito evaluado al precio Studio ($1.53/cr, escenario más exigente)
 * y Starter ($1.81/cr). Incluye fee Stripe 2.9% + prorrateo de $0.30.
 */

export const WORST_CASE_COGS_PER_CREDIT_USD = 0.5075;
export const STUDIO_PRICE_PER_CREDIT_USD = 199 / 130; // ~$1.5308
export const STARTER_PRICE_PER_CREDIT_USD = 29 / 16;  // ~$1.8125

export type ProductUnitRow = {
  id: string;
  product: string;
  profile: "motion_studio" | "cinema_ultra" | "audio_only";
  durationMinutes: number;
  avatarMinutes: number;
  currentCommercialCredits: number;
  minCreditsAtWorstCaseCogs: number;
  observedHistoricalCostUsd: number | null;
  fullEstimatedCogsUsd: number;
  studioRevenueUsd: number;
  studioNetAfterStripeUsd: number;
  baselineMarginPct: number;
  shock10MarginPct: number;
  shock20MarginPct: number;
  shock30MarginPct: number;
  meets60PctAtBaseline: boolean;
  potentiallyDeficit: boolean;
};

const round2 = (n: number) => Math.round(n * 100) / 100;

type InputSpec = {
  id: string;
  product: string;
  profile: ProductUnitRow["profile"];
  durationMinutes: number;
  avatarMinutes: number;
  currentCommercialCredits: number;
  observedHistoricalCostUsd: number | null;
  fullEstimatedCogsUsd: number;
};

const SPECS: InputSpec[] = [
  {
    id: "reel-30s-motion",
    product: "Reels & Shorts",
    profile: "motion_studio",
    durationMinutes: 0.5,
    avatarMinutes: 0,
    currentCommercialCredits: 2,
    observedHistoricalCostUsd: 0.46,
    fullEstimatedCogsUsd: 0.55,
  },
  {
    id: "reel-30s-cinema-ultra",
    product: "Reels & Shorts",
    profile: "cinema_ultra",
    durationMinutes: 0.5,
    avatarMinutes: 0,
    currentCommercialCredits: 12,
    observedHistoricalCostUsd: 5.5124,
    fullEstimatedCogsUsd: 6.09,
  },
  {
    id: "long-form-30m-motion",
    product: "YouTube Long Form",
    profile: "motion_studio",
    durationMinutes: 30,
    avatarMinutes: 0,
    currentCommercialCredits: 29,
    observedHistoricalCostUsd: null,
    fullEstimatedCogsUsd: 11.50,
  },
  {
    id: "long-form-30m-cinema-ultra-civ",
    product: "YouTube Long Form (Civilizaciones V2)",
    profile: "cinema_ultra",
    durationMinutes: 30,
    avatarMinutes: 0,
    currentCommercialCredits: 65,
    observedHistoricalCostUsd: 23.56,
    fullEstimatedCogsUsd: 26.00,
  },
  {
    id: "long-form-30m-cinema-ultra-cap",
    product: "YouTube Long Form (techo $26)",
    profile: "cinema_ultra",
    durationMinutes: 30,
    avatarMinutes: 0,
    currentCommercialCredits: 65,
    observedHistoricalCostUsd: 26.00,
    fullEstimatedCogsUsd: 28.60,
  },
  {
    id: "audio-podcast-30m",
    product: "Audio Podcast Studio",
    profile: "audio_only",
    durationMinutes: 30,
    avatarMinutes: 0,
    currentCommercialCredits: 10,
    observedHistoricalCostUsd: null,
    fullEstimatedCogsUsd: 4.80,
  },
  {
    id: "video-podcast-30m-motion",
    product: "Video Podcast Studio",
    profile: "motion_studio",
    durationMinutes: 30,
    avatarMinutes: 5,
    currentCommercialCredits: 42,
    observedHistoricalCostUsd: null,
    fullEstimatedCogsUsd: 19.50,
  },
  {
    id: "video-podcast-30m-cinema-ultra",
    product: "Video Podcast Studio",
    profile: "cinema_ultra",
    durationMinutes: 30,
    avatarMinutes: 5,
    currentCommercialCredits: 60,
    observedHistoricalCostUsd: null,
    fullEstimatedCogsUsd: 28.10,
  },
];

export function buildProductEconomicsAudit(): ProductUnitRow[] {
  return SPECS.map((s) => {
    const costRef = s.observedHistoricalCostUsd ?? s.fullEstimatedCogsUsd;
    const minCreditsAtWorstCaseCogs = Math.ceil(costRef / WORST_CASE_COGS_PER_CREDIT_USD);
    const studioRevenueUsd = round2(s.currentCommercialCredits * STUDIO_PRICE_PER_CREDIT_USD);
    const stripeFee = studioRevenueUsd * 0.029;
    const studioNetAfterStripeUsd = round2(studioRevenueUsd - stripeFee);
    const marginAt = (mult: number) =>
      round2(((studioNetAfterStripeUsd - s.fullEstimatedCogsUsd * mult) / studioRevenueUsd) * 100);

    const baselineMarginPct = marginAt(1.0);
    return {
      ...s,
      minCreditsAtWorstCaseCogs,
      studioRevenueUsd,
      studioNetAfterStripeUsd,
      baselineMarginPct,
      shock10MarginPct: marginAt(1.1),
      shock20MarginPct: marginAt(1.2),
      shock30MarginPct: marginAt(1.3),
      meets60PctAtBaseline: baselineMarginPct >= 60,
      potentiallyDeficit: baselineMarginPct < 0,
    };
  });
}
