/**
 * Techo de costo del guion con la configuración EFECTIVA del servidor (auditoría Codex A3): las mismas tarifas que
 * usa el registro de gasto (getPricingConfig, con sus overrides PRICING_SCRIPT_*) y el mismo modelo que el escritor
 * (ANTHROPIC_LONG_FORM_SCRIPT_MODEL / ANTHROPIC_SCRIPT_MODEL), que decide el límite de salida de cada llamada.
 */
import { getPricingConfig } from "@/lib/billing/pricing";
import { scriptCostCeiling, DEFAULT_RATES } from "./script-cost-ceiling";

export function configuredScriptModel(env: Record<string, string | undefined> = process.env): string {
  return env.ANTHROPIC_LONG_FORM_SCRIPT_MODEL || env.ANTHROPIC_SCRIPT_MODEL || "claude-sonnet-5";
}

export function configuredScriptCostCeilings(minMinutes = 3, maxMinutes = 30): { ceilings: Record<number, number>; rates: { inputUsdPer1M: number; outputUsdPer1M: number }; model: string } {
  const p = getPricingConfig();
  const rates = { inputUsdPer1M: p.scriptInputUsdPer1MTokens, outputUsdPer1M: p.scriptOutputUsdPer1MTokens, webSearchUsd: DEFAULT_RATES.webSearchUsd };
  const model = configuredScriptModel();
  const ceilings: Record<number, number> = {};
  for (let m = minMinutes; m <= maxMinutes; m++) ceilings[m] = Math.ceil(scriptCostCeiling(m, rates, model).run * 100) / 100;
  return { ceilings, rates: { inputUsdPer1M: rates.inputUsdPer1M, outputUsdPer1M: rates.outputUsdPer1M }, model };
}
