/**
 * Durable financial guard for Gemini-first SaaS script calls.
 *
 * Reuses Atomivid's existing `pi_paid_operations` ledger (`guardPaidCall`, `paidCallKey`,
 * `supabaseLedgerStore`, `supabaseResultStore`, `claimScriptOperation`, `selectResubmission`)
 * with zero parallel tables or duplicate engines:
 * - Writes `RESERVED -> SUBMITTED` BEFORE any HTTP call to Google Gemini.
 * - Replays `COMMITTED` paid responses for identical `inputFingerprint` (zero double charges).
 * - Fences `SUBMITTED` / `PROVIDER_JOB_RECORDED` / `RECONCILIATION_REQUIRED` rows — never retries
 *   or re-submits uncertain/timeout/5xx outcomes.
 * - Refunds (`REFUNDED`, committed_usd = 0) pre-acceptance refusals (`401`/`403`/`400` non-uncertain
 *   as `rejected_final`; `429` as `rejected` with bounded ordinal retries under distinct ledger keys).
 * - Settles actual token cost (including `thoughtsTokenCount` billed at output rates) rounded UP
 *   with `ceilLedgerUsd` to `numeric(12,4)` so ledger caps never under-count.
 * - Strictly independent provider scope (`provider: "gemini"`): never falls back to Anthropic.
 */
import { randomUUID } from "node:crypto";
import { createServiceClient } from "@/lib/supabase/service";
import { guardPaidCall, paidCallKey, PaidCallSettlementLostError, type LedgerStore, type PaidCallClassification, type PaidCallSpec } from "@/lib/paid-calls/gate";
import { supabaseLedgerStore } from "@/lib/paid-calls/supabase-ledger-store";
import { supabaseResultStore, paidResultPath, type PaidResultStore } from "@/lib/paid-calls/result-store";
import { stableHash } from "@/lib/production-intelligence/canonical";
import { GeminiScriptError, resolveGeminiScriptPricing, estimateGeminiScriptCostUsd, type GeminiScriptPricingRates, type GeminiWriterResult } from "@/lib/providers/script/gemini-script";
import { supplyGuardRequired } from "./server";
import { ceilLedgerUsd } from "./anthropic-cost";
import { currentSupplyScope, selectResubmission } from "./anthropic";
import { admitDocumentaryCall } from "./documentary-step";
import { claimScriptOperation, scriptBlockState, ScriptLedgerUnavailableError, ScriptReconciliationRequiredError, type ScriptOpRow } from "./script-intent";

export const GEMINI_REJECTED_RETRIES = 2;
export const geminiRetryDelayMs = (attempt: number): number => Math.min(2_000 * 2 ** (attempt - 1), 8_000);

type GeminiReservationParams = { model: string; max_tokens: number } & Record<string, unknown>;

/**
 * Conservative upper-bound reservation for a Gemini `generateContent` script call.
 * Reserves request JSON bytes (safe upper bound >= token count) + 8,192 prompt overhead
 * at input rate, plus full `max_tokens` at output rate (covers thinking tokens billed as output).
 */
export function geminiReservationUsd(params: GeminiReservationParams, rates: GeminiScriptPricingRates): number {
  const inputTokensUpper = Buffer.byteLength(JSON.stringify(params)) + 8_192;
  const outputTokensUpper = Math.max(128, Math.floor(params.max_tokens));
  const usd = (inputTokensUpper * rates.inputUsdPer1MTokens + outputTokensUpper * rates.outputUsdPer1MTokens) / 1e6;
  if (!(usd > 0) || !Number.isFinite(usd)) throw new Error("GEMINI_SCRIPT_COST_UNVERIFIED");
  return usd;
}

/** Computes actual settled cost for a Gemini response, falling back conservatively to `reservedUsd` if usage is missing. */
export function geminiActualCostUsd(
  rates: GeminiScriptPricingRates,
  usage: { input_tokens: number; output_tokens: number } | undefined,
  reservedUsd: number,
): number {
  if (
    !usage ||
    !Number.isFinite(usage.input_tokens) ||
    usage.input_tokens < 0 ||
    !Number.isFinite(usage.output_tokens) ||
    usage.output_tokens < 0
  ) {
    return reservedUsd;
  }
  return estimateGeminiScriptCostUsd(usage, rates);
}

/**
 * Maps Gemini errors onto `guardPaidCall` billing classifications:
 * - `auth_error` (401/403) or non-uncertain `invalid_response` (HTTP 400) -> `rejected_final` (REFUNDED, no retry).
 * - `rate_limited` (429) -> `rejected` (REFUNDED, bounded retry under a distinct ordinal key).
 * - `upstream_error` (5xx / network drop), `timeout`, or any `billingUncertain: true` error -> `uncertain` (`RECONCILIATION_REQUIRED`).
 */
export function classifyGeminiError(error: unknown): PaidCallClassification {
  if (error instanceof GeminiScriptError) {
    if (error.kind === "auth_error" || error.kind === "not_configured") return { kind: "rejected_final" };
    if (error.kind === "rate_limited") return { kind: "rejected" };
    if (error.kind === "invalid_response" && !error.billingUncertain) return { kind: "rejected_final" };
    return { kind: "uncertain" };
  }
  return { kind: "uncertain" };
}

/** Reads every guarded Gemini script operation for this project (never mixes with Anthropic rows). */
export async function loadGeminiScriptOperations(projectId: string): Promise<ScriptOpRow[]> {
  const { data, error } = await createServiceClient()
    .from("pi_paid_operations")
    .select("status, shot_id, updated_at, idempotency_key")
    .eq("project_id", projectId)
    .eq("provider", "gemini")
    .eq("method", "generate_script");
  if (error) throw new ScriptLedgerUnavailableError("gemini script ledger read failed");
  return (data ?? []) as ScriptOpRow[];
}

export async function replayPaidGeminiCall<T>(
  params: { model: string } & Record<string, unknown>,
  deps: {
    store?: Pick<LedgerStore, "get">;
    results?: Pick<PaidResultStore, "getJson">;
    guard?: boolean;
    scope?: { projectId: string; intentId: string; stepKeyed?: boolean };
  } = {},
): Promise<T | null> {
  if (!(deps.guard ?? supplyGuardRequired())) return null;
  const scope = deps.scope ?? currentSupplyScope();
  if (!scope || scope.stepKeyed) return null;
  const service = deps.store && deps.results ? null : createServiceClient();
  const store = deps.store ?? supabaseLedgerStore(service!);
  const results = deps.results ?? supabaseResultStore(service!);
  const spec: PaidCallSpec = {
    projectId: scope.projectId,
    shotId: `script:${scope.intentId}:${stableHash(params, 16)}`,
    provider: "gemini",
    model: params.model,
    method: "generate_script",
    inputFingerprint: params,
    reservedUsd: 0,
  };
  for (let ordinal = 0; ordinal <= GEMINI_REJECTED_RETRIES; ordinal++) {
    const op = await store.get(paidCallKey(spec, ordinal));
    if (op?.status === "COMMITTED" && op.resultRef) return results.getJson<T>(op.resultRef);
  }
  return null;
}

type GuardScope = {
  projectId: string;
  intentId: string;
  uncertainResubmits?: number;
  claimBeforeCall?: boolean;
  stepKeyed?: boolean;
};

/**
 * Pure injectable durable ledger wrapper for Gemini script calls (mirrors `guardScriptLedgerCall`
 * for Anthropic while keeping `provider: "gemini"` strictly isolated).
 */
export async function guardGeminiLedgerCall<T>(
  deps: {
    store: LedgerStore;
    results: Pick<PaidResultStore, "putJson" | "getJson">;
    now?: () => number;
    maxRejectedRetries?: number;
    retryDelayMs?: (attempt: number) => number;
    load?: (projectId: string) => Promise<ScriptOpRow[]>;
  },
  scope: GuardScope,
  params: { model: string } & Record<string, unknown>,
  upperUsd: number,
  actualCostUsd: (result: T) => number,
  invoke: () => Promise<T>,
) {
  const { store, results } = deps;
  const beforeRetry = deps.load
    ? async () => {
        const rows = await deps.load!(scope.projectId);
        const foreign = rows.filter((r) => !r.shot_id.startsWith(`script:${scope.intentId}:`));
        const state = scriptBlockState(foreign, (deps.now ?? Date.now)());
        if (state) {
          throw new ScriptReconciliationRequiredError(
            state,
            "another Gemini script operation of this request became active or uncertain during the retry wait",
          );
        }
      }
    : undefined;

  const spec: PaidCallSpec = scope.stepKeyed
    ? {
        projectId: scope.projectId,
        shotId: `script:${scope.intentId}:paso`,
        provider: "gemini",
        model: params.model,
        method: "generate_script",
        inputFingerprint: { step: scope.intentId },
        reservedUsd: upperUsd,
      }
    : {
        projectId: scope.projectId,
        shotId: `script:${scope.intentId}:${stableHash(params, 16)}`,
        provider: "gemini",
        model: params.model,
        method: "generate_script",
        inputFingerprint: params,
        reservedUsd: upperUsd,
      };

  const existing = await selectResubmission(store, spec, scope.uncertainResubmits ?? 0);
  admitDocumentaryCall(existing?.status);
  if (scope.claimBeforeCall) {
    await claimScriptOperation(
      store,
      {
        idempotencyKey: paidCallKey(spec),
        projectId: spec.projectId,
        shotId: spec.shotId,
        provider: spec.provider,
        model: spec.model,
        method: spec.method,
        attemptKind: "initial",
        reservedUsd: spec.reservedUsd,
      },
      (deps.now ?? Date.now)(),
    );
  }

  try {
    return await guardPaidCall<T>(store, spec, {
      async call({ key }) {
        const result = await invoke();
        const costUsd = actualCostUsd(result);
        const resultRef = paidResultPath(scope.projectId, key, "gemini-script.json");
        await results.putJson(resultRef, result);
        return { result, costUsd, resultRef };
      },
      load: (ref) => results.getJson<T>(ref),
      classify: classifyGeminiError,
      maxRejectedRetries: deps.maxRejectedRetries ?? GEMINI_REJECTED_RETRIES,
      retryDelayMs: deps.retryDelayMs ?? geminiRetryDelayMs,
      beforeRetry,
    });
  } catch (e) {
    if (e instanceof PaidCallSettlementLostError) {
      throw new ScriptReconciliationRequiredError(e.block, e.message);
    }
    throw e;
  }
}

/**
 * Production entry point used by `documentary-script.ts` when `scriptProvider === "gemini"`.
 * Outside enforced supply guard (local dev / unit tests), invokes directly with zero DB dependency.
 */
export async function supplyProtectedGemini(
  params: GeminiReservationParams,
  invoke: () => Promise<GeminiWriterResult>,
): Promise<GeminiWriterResult> {
  if (!supplyGuardRequired()) return invoke();
  const rates = resolveGeminiScriptPricing(params.model);
  const upperUsd = ceilLedgerUsd(geminiReservationUsd(params, rates));
  const scope: GuardScope = currentSupplyScope() ?? { projectId: "operator-gemini-script", intentId: randomUUID() };
  const service = createServiceClient();
  const paid = await guardGeminiLedgerCall<GeminiWriterResult>(
    {
      store: supabaseLedgerStore(service),
      results: supabaseResultStore(service),
      load: loadGeminiScriptOperations,
    },
    scope,
    params,
    upperUsd,
    (result: GeminiWriterResult) => ceilLedgerUsd(geminiActualCostUsd(rates, result.usage, upperUsd)),
    invoke,
  );
  return paid.result;
}
