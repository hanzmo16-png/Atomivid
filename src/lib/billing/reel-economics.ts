/**
 * Pure unit-economics and margin guard for Reels/Shorts subscriptions.
 *
 * Uses the repository's real plan prices (`PLAN_CONFIGS`), provider pricing config (`getPricingConfig()`),
 * and per-Reel spend cap (`reelProviderSpendCap`) without touching Stripe checkout or billing state.
 * Exposes break-even spend caps and detects tariff drift (e.g., ElevenLabs default $0.10/1k vs live $0.20/1k).
 */
import { PLAN_CONFIGS, PLAN_ORDER, type PlanId } from "./plans";
import { getPricingConfig } from "./pricing";
import { reelProviderSpendCap } from "@/lib/supply/reel-budget";

export const STRIPE_PERCENT_FEE = 0.029;
export const STRIPE_FIXED_FEE_USD = 0.30;

export type ReelPlanEconomics = {
  planId: PlanId;
  name: string;
  priceUsdPerMonth: number;
  monthlyReelLimit: number;
  stripeFeeUsd: number;
  netMonthlyRevenueUsd: number;
  grossRevenuePerReelUsd: number;
  netRevenuePerReelUsd: number;
  configuredCapPerReelUsd: number;
  /** Worst-case monthly margin if every Reel uses the full spend cap. */
  worstCaseMonthlyMarginUsd: number;
  /** Worst-case per-Reel margin at full spend cap. */
  worstCasePerReelMarginUsd: number;
  /** Maximum spend per Reel to preserve at least `targetGrossMargin` (e.g., 0.65). */
  maxCostPerReelForTargetMarginUsd: number;
  /** Estimated COGS for a typical 30s visual Reel using active pricing config (script + voice + render). */
  estimatedTypical30sCostUsd: number;
  /** Estimated gross margin % for a full-quota month of typical 30s Reels. */
  estimatedTypical30sMarginPct: number;
  profitableAtFullCap: boolean;
};

export type ReelEconomicsReport = {
  configuredCapPerReelUsd: number;
  elevenLabsUsdPer1kChars: number;
  plans: ReelPlanEconomics[];
  warnings: string[];
};

const round2 = (n: number) => Math.round(n * 100) / 100;
const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

/** Typical 30s Reel estimate (~84 words ≈ 520 chars narration, ~1,800 input / ~600 output script tokens, ~1.5 min render). */
export function estimateTypical30sReelCostUsd(pricing = getPricingConfig()): number {
  const scriptUsd = (1800 / 1_000_000) * pricing.scriptInputUsdPer1MTokens
    + (600 / 1_000_000) * pricing.scriptOutputUsdPer1MTokens;
  const voiceUsd = (520 / 1000) * pricing.elevenLabsUsdPer1kChars;
  const renderUsd = 1.5 * pricing.renderUsdPerMinute;
  const musicUsd = pricing.musicUsdPerTrack;
  return round4(scriptUsd + voiceUsd + renderUsd + musicUsd);
}

export type ReelTierCostBreakdown = {
  tier: "standard" | "premium";
  scriptUsd: number;
  visualDirectionUsd: number;
  voiceUsd: number;
  imagesUsd: number;
  renderUsd: number;
  storageUsd: number;
  egressUsd: number;
  retryBufferUsd: number;
  totalUsd: number;
};

/**
 * Full unit-cost breakdown separating Standard (stock footage) vs Premium (8× Recraft V4 + Gemini visual director).
 * Incorporates observed production pilot 62ea6031: $0.1103 per 544-char ElevenLabs pass ($0.2028/1k chars;
 * note the pilot executed 2 passes = $0.2206 due to speed-fit) + 8× $0.035 Recraft V4 = $0.2800.
 * Read-only reporting helper — never alters PLAN_CONFIGS, Stripe prices, or REEL_MAX_PROVIDER_SPEND_USD.
 */
export function estimateReelTierCostBreakdown(opts: {
  tier: "standard" | "premium";
  chars?: number;
  elevenLabsUsdPer1kChars?: number;
  ttsPasses?: number;
  sceneCount?: number;
  recraftUsdPerImage?: number;
  geminiScriptUsd?: number;
  geminiDirectorUsd?: number;
  renderUsd?: number;
  storageUsd?: number;
  egressUsd?: number;
  retryBufferPct?: number;
}): ReelTierCostBreakdown {
  const chars = opts.chars ?? 544;
  const elRate = opts.elevenLabsUsdPer1kChars ?? 0.2028;
  const ttsPasses = opts.ttsPasses ?? 1;
  const sceneCount = opts.sceneCount ?? 8;
  const recraftRate = opts.recraftUsdPerImage ?? 0.035;
  const scriptUsd = round4(opts.geminiScriptUsd ?? 0.004);
  const visualDirectionUsd = round4(opts.tier === "premium" ? (opts.geminiDirectorUsd ?? 0.008) : 0);
  const voiceUsd = round4((chars / 1000) * elRate * ttsPasses);
  const imagesUsd = round4(opts.tier === "premium" ? sceneCount * recraftRate : 0);
  const renderUsd = round4(opts.renderUsd ?? 0.012); // ~2 min Linux runner amortized
  const storageUsd = round4(opts.storageUsd ?? 0.002); // ~5 MiB MP4 + intermediates
  const egressUsd = round4(opts.egressUsd ?? 0.001); // ~10 MB downloads/views
  const subtotal = scriptUsd + visualDirectionUsd + voiceUsd + imagesUsd + renderUsd + storageUsd + egressUsd;
  const retryBufferUsd = round4(subtotal * (opts.retryBufferPct ?? 0.12));
  return {
    tier: opts.tier,
    scriptUsd,
    visualDirectionUsd,
    voiceUsd,
    imagesUsd,
    renderUsd,
    storageUsd,
    egressUsd,
    retryBufferUsd,
    totalUsd: round4(subtotal + retryBufferUsd),
  };
}

export function evaluateReelEconomics(opts: {
  env?: Record<string, string | undefined>;
  targetGrossMargin?: number;
  observedElevenLabsUsdPer1kChars?: number;
} = {}): ReelEconomicsReport {
  const env = opts.env ?? process.env;
  const targetMargin = opts.targetGrossMargin ?? 0.65;
  const cap = reelProviderSpendCap(env);
  const pricing = {
    scriptInputUsdPer1MTokens: Number(env.PRICING_SCRIPT_INPUT_USD_PER_1M_TOKENS || 2),
    scriptOutputUsdPer1MTokens: Number(env.PRICING_SCRIPT_OUTPUT_USD_PER_1M_TOKENS || 10),
    elevenLabsUsdPer1kChars: Number(env.PRICING_ELEVENLABS_USD_PER_1K_CHARS || 0.1),
    renderUsdPerMinute: Number(env.PRICING_RENDER_USD_PER_MINUTE || 0.006),
    musicUsdPerTrack: Number(env.PRICING_MUSIC_USD_PER_TRACK || 0),
  };
  const typical30sCost = estimateTypical30sReelCostUsd(pricing);
  const warnings: string[] = [];

  if (
    opts.observedElevenLabsUsdPer1kChars !== undefined &&
    opts.observedElevenLabsUsdPer1kChars > pricing.elevenLabsUsdPer1kChars + 1e-6
  ) {
    warnings.push(
      `Desviación de tarifa ElevenLabs: config=${pricing.elevenLabsUsdPer1kChars.toFixed(3)} USD/1k vs observado=${opts.observedElevenLabsUsdPer1kChars.toFixed(3)} USD/1k.`,
    );
  }

  const plans = PLAN_ORDER.map((planId): ReelPlanEconomics => {
    const plan = PLAN_CONFIGS[planId];
    const stripeFeeUsd = round2(plan.priceUsdPerMonth * STRIPE_PERCENT_FEE + STRIPE_FIXED_FEE_USD);
    const netMonthlyRevenueUsd = round2(plan.priceUsdPerMonth - stripeFeeUsd);
    const grossRevenuePerReelUsd = round4(plan.priceUsdPerMonth / plan.monthlyNormalLimit);
    const netRevenuePerReelUsd = round4(netMonthlyRevenueUsd / plan.monthlyNormalLimit);
    const worstCasePerReelMarginUsd = round4(netRevenuePerReelUsd - cap);
    const worstCaseMonthlyMarginUsd = round2(netMonthlyRevenueUsd - cap * plan.monthlyNormalLimit);
    const maxCostPerReelForTargetMarginUsd = round4(netRevenuePerReelUsd * (1 - targetMargin));
    const typicalNetMargin = netRevenuePerReelUsd - typical30sCost;
    const estimatedTypical30sMarginPct = round2((typicalNetMargin / netRevenuePerReelUsd) * 100);
    const profitableAtFullCap = worstCaseMonthlyMarginUsd >= 0;

    if (!profitableAtFullCap) {
      warnings.push(
        `Plan ${plan.name}: REEL_MAX_PROVIDER_SPEND_USD (${cap.toFixed(2)}) supera el ingreso neto por Reel (${netRevenuePerReelUsd.toFixed(2)}); pérdida máxima mensual ${worstCaseMonthlyMarginUsd.toFixed(2)} USD si un cliente agota su cuota al techo.`,
      );
    }

    return {
      planId,
      name: plan.name,
      priceUsdPerMonth: plan.priceUsdPerMonth,
      monthlyReelLimit: plan.monthlyNormalLimit,
      stripeFeeUsd,
      netMonthlyRevenueUsd,
      grossRevenuePerReelUsd,
      netRevenuePerReelUsd,
      configuredCapPerReelUsd: cap,
      worstCaseMonthlyMarginUsd,
      worstCasePerReelMarginUsd,
      maxCostPerReelForTargetMarginUsd,
      estimatedTypical30sCostUsd: typical30sCost,
      estimatedTypical30sMarginPct,
      profitableAtFullCap,
    };
  });

  return {
    configuredCapPerReelUsd: cap,
    elevenLabsUsdPer1kChars: pricing.elevenLabsUsdPer1kChars,
    plans,
    warnings,
  };
}
