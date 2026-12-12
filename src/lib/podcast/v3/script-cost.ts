/**
 * Costo del guion con IA ANTES de pedirlo (rediseño 2026-12-12). Sale de las tarifas del código (getPricingConfig:
 * PRICING_SCRIPT_INPUT/OUTPUT_USD_PER_1M_TOKENS) y de los topes de tokens del propio guion por bloques (long-script.ts).
 * Honesto: el tope de salida (max_tokens) es conocido; los tokens de ENTRADA por llamada son un SUPUESTO (se dice).
 * El gasto real lo acota además el tope diario por persona (scriptDailyCapUsd, aplicado en el servidor).
 */
import { ABSORB_MAX, MAX_EXTENSIONS_PER_BLOCK, PLAN_MAX_TOKENS, MAX_ATTEMPTS_PER_STEP, segmentChars, segmentCount, segmentMaxTokens } from "./long-script";

/** Tope diario de guion con IA por persona (USD en 24 h; PODCAST_SCRIPT_DAILY_USD, 3 por defecto, entre 0,5 y 50). */
export function scriptDailyCapUsd(env: Record<string, string | undefined>): number {
  const v = Number(env.PODCAST_SCRIPT_DAILY_USD);
  return Number.isFinite(v) && v > 0 ? Math.min(50, Math.max(0.5, v)) : 3;
}

/** Supuesto de entrada por llamada (instrucciones + escaleta + contexto del bloque anterior). No medido en producción. */
export const ASSUMED_INPUT_TOKENS_PER_CALL = 3000;
export type ScriptRates = { inputUsdPer1M: number; outputUsdPer1M: number; dailyCapUsd: number };
export type ScriptCost = { calls: number; blocks: number; outputTokensMax: number; inputTokensAssumed: number; usdUpTo: number; usdWorstCase: number; callsWorstCase: number; outputTokensWorstCase: number; dailyCapUsd: number };

export function aiScriptCost(minutes: number, r: ScriptRates): ScriptCost | null {
  if (![r.inputUsdPer1M, r.outputUsdPer1M, r.dailyCapUsd].every(v => Number.isFinite(v) && v > 0)) return null; // sin tarifa no se inventa una cifra
  const m = Math.min(60, Math.max(1, Math.round(Number(minutes) || 5)));
  const blocks = segmentCount(m), calls = 1 + blocks;
  const outputTokensMax = PLAN_MAX_TOKENS + blocks * segmentMaxTokens(segmentChars(m));
  const inputTokensAssumed = calls * ASSUMED_INPUT_TOKENS_PER_CALL;
  const usd = (outputTokensMax * r.outputUsdPer1M + inputTokensAssumed * r.inputUsdPer1M) / 1e6;
  const round = (x: number) => Math.ceil(x * 100) / 100;
  // Invalid full attempts consume the same block counter; extensions belong only to its accepted attempt.
  // Bound adjusted output targets conservatively, without multiplying extensions by failed attempts.
  const maxBlockTokens = segmentMaxTokens(Math.max(1200, Math.round(segmentChars(m) * ABSORB_MAX)));
  const callsWorstCase = MAX_ATTEMPTS_PER_STEP + blocks * (MAX_ATTEMPTS_PER_STEP + MAX_EXTENSIONS_PER_BLOCK);
  const outputTokensWorstCase = MAX_ATTEMPTS_PER_STEP * PLAN_MAX_TOKENS + blocks * (MAX_ATTEMPTS_PER_STEP + MAX_EXTENSIONS_PER_BLOCK) * maxBlockTokens;
  const worst = (outputTokensWorstCase * r.outputUsdPer1M + callsWorstCase * ASSUMED_INPUT_TOKENS_PER_CALL * r.inputUsdPer1M) / 1e6;
  return { calls, blocks, outputTokensMax, inputTokensAssumed, usdUpTo: round(usd), usdWorstCase: round(worst), callsWorstCase, outputTokensWorstCase, dailyCapUsd: r.dailyCapUsd };
}
