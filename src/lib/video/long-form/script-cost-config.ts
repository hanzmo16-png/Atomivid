/**
 * Techo de costo del guion con la configuración EFECTIVA del servidor (auditoría Codex A3): las mismas tarifas que
 * usa el registro de gasto (getPricingConfig, con sus overrides PRICING_SCRIPT_*) y el mismo modelo que el escritor
 * (ANTHROPIC_LONG_FORM_SCRIPT_MODEL / ANTHROPIC_SCRIPT_MODEL), que decide el límite de salida de cada llamada.
 */
import { getPricingConfig, scriptPricingIssues } from "@/lib/billing/pricing";
import { scriptCostCeiling, DEFAULT_RATES } from "./script-cost-ceiling";

export function configuredScriptModel(env: Record<string, string | undefined> = process.env): string {
  return env.ANTHROPIC_LONG_FORM_SCRIPT_MODEL || env.ANTHROPIC_SCRIPT_MODEL || "claude-sonnet-5";
}

/** Same worst-case call plan and effective prices as the customer quote. */
export function configuredScriptDemand(minutes: number) {
  if (!Number.isFinite(minutes) || minutes < 3 || minutes > 30) throw new Error("Invalid documentary duration");
  if (scriptPricingIssues({ ...process.env, ANTHROPIC_SCRIPT_MODEL: configuredScriptModel() }).length)
    throw new Error("Documentary script price unverified");
  const pricing = getPricingConfig();
  const plan = scriptCostCeiling(minutes, { inputUsdPer1M: pricing.scriptInputUsdPer1MTokens,
    outputUsdPer1M: pricing.scriptOutputUsdPer1MTokens, webSearchUsd: DEFAULT_RATES.webSearchUsd }, configuredScriptModel());
  const usd = Math.ceil(plan.run * 100) / 100;
  return { provider: "anthropic", unit: "usd" as const, units: usd, usd, calls: plan.callCount };
}

export function configuredScriptCostCeilings(minMinutes = 3, maxMinutes = 30): { ceilings: Record<number, number>; rates: { inputUsdPer1M: number; outputUsdPer1M: number }; model: string } {
  const p = getPricingConfig();
  const rates = { inputUsdPer1M: p.scriptInputUsdPer1MTokens, outputUsdPer1M: p.scriptOutputUsdPer1MTokens, webSearchUsd: DEFAULT_RATES.webSearchUsd };
  const model = configuredScriptModel();
  const ceilings: Record<number, number> = {};
  for (let m = minMinutes; m <= maxMinutes; m++) ceilings[m] = Math.ceil(scriptCostCeiling(m, rates, model).run * 100) / 100;
  return { ceilings, rates: { inputUsdPer1M: rates.inputUsdPer1M, outputUsdPer1M: rates.outputUsdPer1M }, model };
}
