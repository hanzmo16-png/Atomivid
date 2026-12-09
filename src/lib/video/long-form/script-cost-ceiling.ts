/**
 * Costo MÁXIMO de un guion Long Form, calculado ANTES de ejecutarlo (P0 2026-12-09). Peor caso de una ejecución
 * completa: cada llamada que el código puede hacer se cuenta con su `max_tokens` COMPLETO de salida y con una
 * entrada mayor que la más grande observada en producción (job c2e24d3c, 9-dic: máx. 44 568 tokens de entrada).
 * Sin reintentos del propietario: cada «Reintentar» o «Pedir otra corrección» se presupuesta aparte (ver extras).
 * Las tarifas por defecto son las de src/lib/billing/pricing.ts (PRICING_SCRIPT_*), sobreescribibles por entorno.
 */
import { documentaryOutputBudget } from "./script-output-budget";
import { MAX_CONTINUATIONS } from "./narrative-fragments";
import { FUNCTION_REPAIR_MAX_TOKENS } from "./editorial-function-repair";
import { VISUAL_SCENE_REPAIR_MAX_TOKENS } from "./visual-scene-repair";
import { MAX_EDITORIAL_ROUNDS, MAX_SCRIPT_RETRIES } from "./script-jobs";

export type Rates = { inputUsdPer1M: number; outputUsdPer1M: number; webSearchUsd: number };
export const DEFAULT_RATES: Rates = { inputUsdPer1M: 2, outputUsdPer1M: 10, webSearchUsd: 0.01 };
/** Entradas máximas supuestas (tokens), con margen sobre lo observado. */
export const INPUT_CEILING = { research: 30_000, writer: 40_000, correctionWriter: 70_000, review: 70_000, repair: 70_000, visualPlan: 25_000, smallRepair: 15_000 };

type Call = { label: string; count: number; inputTokens: number; outputTokens: number; webSearches?: number };
const usd = (c: Call, r: Rates) => c.count * ((c.inputTokens * r.inputUsdPer1M + c.outputTokens * r.outputUsdPer1M) / 1e6 + (c.webSearches ?? 0) * r.webSearchUsd);

export function scriptCallPlan(minutes: number, model = "claude-sonnet-5"): Call[] {
  const beats = Math.min(20, Math.max(5, Math.round(minutes * 60 / 90)));
  const writerOut = documentaryOutputBudget(model).max_tokens;
  const writerCalls = 1 + MAX_CONTINUATIONS;
  const reviewOut = Math.max(6000, 600 * beats);
  const perPass: Call[] = [
    { label: "revisión editorial", count: 1, inputTokens: INPUT_CEILING.review, outputTokens: reviewOut },
    { label: "reparación de referencias del revisor", count: 1, inputTokens: INPUT_CEILING.repair, outputTokens: 1500 },
    { label: "reparación de la apertura", count: 1, inputTokens: INPUT_CEILING.smallRepair, outputTokens: 800 },
    { label: "reclasificación de funciones", count: 1, inputTokens: INPUT_CEILING.repair, outputTokens: FUNCTION_REPAIR_MAX_TOKENS },
  ];
  return [
    // Research: 1 search; extended reasoning can double the visible output, as the ledger reservation assumes.
    { label: "investigación (1 búsqueda web)", count: 1, inputTokens: INPUT_CEILING.research, outputTokens: 4000 * 2, webSearches: 1 },
    { label: "escritura del guion (1 + continuaciones)", count: writerCalls, inputTokens: INPUT_CEILING.writer, outputTokens: writerOut },
    ...perPass.map(c => ({ ...c, label: `${c.label} (pase 1)` })),
    { label: "corrección del guion (1 + continuaciones)", count: writerCalls, inputTokens: INPUT_CEILING.correctionWriter, outputTokens: writerOut },
    ...perPass.map(c => ({ ...c, label: `${c.label} (pase 2)` })),
    { label: "plan visual por bloque", count: beats, inputTokens: INPUT_CEILING.visualPlan, outputTokens: 4000 },
    { label: "reparación de anclas visuales por bloque", count: beats, inputTokens: INPUT_CEILING.smallRepair, outputTokens: 800 },
    { label: "reparación de una escena por bloque", count: beats, inputTokens: INPUT_CEILING.smallRepair, outputTokens: VISUAL_SCENE_REPAIR_MAX_TOKENS },
  ];
}

export function scriptCostCeiling(minutes: number, rates: Rates = DEFAULT_RATES, model = "claude-sonnet-5") {
  const calls = scriptCallPlan(minutes, model);
  const lines = calls.map(c => ({ ...c, usd: usd(c, rates) }));
  const run = lines.reduce((s, l) => s + l.usd, 0);
  const writerOut = documentaryOutputBudget(model).max_tokens;
  const beats = Math.min(20, Math.max(5, Math.round(minutes * 60 / 90)));
  // Owner actions after a failure, each bounded by the job's counters (script-jobs.ts).
  const extraRound = usd({ label: "", count: 1 + MAX_CONTINUATIONS, inputTokens: INPUT_CEILING.correctionWriter, outputTokens: writerOut }, rates)
    + usd({ label: "", count: 1, inputTokens: INPUT_CEILING.review, outputTokens: Math.max(6000, 600 * beats) }, rates)
    + usd({ label: "", count: 1, inputTokens: INPUT_CEILING.repair, outputTokens: 1500 + 800 + FUNCTION_REPAIR_MAX_TOKENS }, rates);
  const retry = usd({ label: "", count: 1 + MAX_CONTINUATIONS, inputTokens: INPUT_CEILING.correctionWriter, outputTokens: writerOut }, rates);
  const withAllOwnerActions = run + MAX_EDITORIAL_ROUNDS * extraRound + MAX_SCRIPT_RETRIES * retry;
  return { calls: lines, callCount: lines.reduce((s, l) => s + l.count, 0), run, extraRound, retry, withAllOwnerActions };
}
