import type { SupabaseClient } from "@supabase/supabase-js";
import type { PaidOperation } from "@/lib/production-intelligence/ledger";
import { isProductionRuntime } from "@/lib/providers/production";
import { SupplyUnavailableError } from "./policy";
import { isRecoveryBudgetRefusal, RecoveryBudgetExceededError } from "./recovery-budget";
import { REFRESHABLE_PROVIDERS, refreshProviderSnapshot, type RefreshableProvider } from "./monitor";
import { JobEnvelopeExhaustedError } from "./job";
import { isReelBudgetRefusal, ReelBudgetExceededError } from "./reel-budget";
import { assertSharedAccountAdmission } from "./shared-account-guard";

/** Explicit opt-in locally; mandatory in production. There is no production bypass flag. */
export function supplyGuardRequired(): boolean {
  return isProductionRuntime() || process.env.SUPPLY_GUARD_ENFORCED === "true";
}
/** The balance reason pi_supply_state gives when the last provider reading is older than its 5-minute validity. */
const STALE_BALANCE = "balance unverified or stale";

/** Escala 2026-12-13: cuánto espera una llamada su turno cuando el proveedor está en su máximo de concurrencia
 *  (SUPPLY_CONCURRENCY_WAIT_MS, 30 s por defecto, máx. 240 s; 0 = falla de inmediato como antes). Acotado para caber en
 *  las funciones de Vercel (300 s). Nada se envía al proveedor mientras espera: la fila sigue RESERVED. */
export function supplyConcurrencyWaitMs(env: Record<string, string | undefined> = process.env): number {
  const raw = env.SUPPLY_CONCURRENCY_WAIT_MS?.trim();
  const v = raw ? Number(raw) : NaN;
  return Number.isFinite(v) && v >= 0 ? Math.min(240_000, v) : 30_000;
}
const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function submitWithSupply(service: SupabaseClient, op: PaidOperation, deps: { refresh?: typeof refreshProviderSnapshot; sleep?: (ms: number) => Promise<void>; concurrencyWaitMs?: number } = {}): Promise<boolean> {
  // An omitted/zero cost is not proof that a paid image, video or music call is free.
  // Exact prepaid character demand can still be checked independently of a cash estimate.
  if (!(Number.isFinite(op.reservedUsd) && op.reservedUsd > 0)
    && !(Number.isFinite(op.capacityUnits) && (op.capacityUnits ?? 0) > 0))
    throw new SupplyUnavailableError(op.provider, "paid cost and units unverified");
  const submit = async () => {
    await assertSharedAccountAdmission(service, op.provider);
    const { data, error } = await service.rpc("pi_submit_with_supply", { p_key: op.idempotencyKey, p_units: op.capacityUnits ?? null });
    if (error || !data || typeof data !== "object") throw new SupplyUnavailableError(op.provider, "control unavailable");
    return data as { submitted?: boolean; reason?: string; capUsd?: unknown; committedUsd?: unknown; pendingUsd?: unknown; requestedUsd?: unknown };
  };
  let result = await submit();
  // Just-in-time balance (same rule as the start click): a worker reaching its paid call after the
  // 5-minute validity re-reads the provider's balance ONCE (billing GET only) and the atomic check runs
  // again. Nothing was sent to the provider yet; the row stays RESERVED. The validity is not extended
  // and an unverifiable balance still refuses.
  if (!result.submitted && result.reason === STALE_BALANCE && (REFRESHABLE_PROVIDERS as readonly string[]).includes(op.provider)) {
    const refreshed = await (deps.refresh ?? refreshProviderSnapshot)(service, op.provider as RefreshableProvider).catch(() => false);
    if (refreshed) result = await submit();
  }
  // Concurrencia: en vez de fallar, espera turno (cola) con espera creciente y acotada; luego la regla de siempre.
  const waitMs = deps.concurrencyWaitMs ?? supplyConcurrencyWaitMs();
  for (let waited = 0, step = 2_000; !result.submitted && result.reason === "concurrency" && waited < waitMs; step = Math.min(step * 2, 10_000)) {
    const pause = Math.min(step, waitMs - waited);
    await (deps.sleep ?? realSleep)(pause); waited += pause;
    result = await submit();
  }
  if (result.reason === "already_claimed") return false;
  if (!result.submitted && isReelBudgetRefusal(result.reason)) throw new ReelBudgetExceededError(result.reason, result.capUsd);
  // A job's recovery budget refused this call (atomically, before the provider): terminal, never "wait for supply".
  if (!result.submitted && isRecoveryBudgetRefusal(result.reason)) throw new RecoveryBudgetExceededError(result as { reason: string });
  // The attempt's envelope cannot cover this call (worker sized it above what the start reserved, or the
  // job already consumed it). Waiting never fixes it: fail clearly instead of queueing forever.
  if (!result.submitted && result.reason === "job envelope exhausted") throw new JobEnvelopeExhaustedError(op.provider);
  if (!result.submitted) throw new SupplyUnavailableError(op.provider, result.reason ?? "unverified supply");
  return true;
}

/** Read-only check before the render CAS; an unavailable supplier must not spend a render attempt. */
export async function assertSupplyPreflight(service: SupabaseClient, providers: string[]): Promise<void> {
  if (!supplyGuardRequired()) return;
  for (const provider of [...new Set(providers)].filter(p => p !== "fixture" && p !== "curated-library")) {
    const { data, error } = await service.rpc("pi_supply_state", { p_provider: provider });
    const state = data as { level?: string; reason?: string } | null;
    if (error || !state || state.level === "UNKNOWN" || state.level === "RED")
      throw new SupplyUnavailableError(provider, state?.reason ?? "control unavailable");
  }
}
