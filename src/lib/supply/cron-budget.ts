/**
 * Verifiable monthly spend cap for /api/cron/supply (Hans t1023u / t1021u).
 * Conservative estimates use gru1 + 4 GB + billed wall time, the same worst
 * case as docs/proposals/supply-cron/COST.md (Vercel Fluid Pro prices
 * 2026-11-29: https://vercel.com/docs/functions/usage-and-pricing).
 * This is cron-accounting only — it never writes pi_paid_operations or
 * reservations. The budget cannot be raised above USD 1 via env.
 */
export const SUPPLY_CRON_MONTHLY_BUDGET_USD = 1;
/** Must match the route `export const maxDuration` literal and supply-cron.ts. */
export const CRON_BUDGET_MAX_DURATION_S = 1;
export const GRU1_CPU_USD_PER_H = 0.221;
export const GRU1_MEM_USD_PER_GB_H = 0.0183;
export const WORST_MEMORY_GB = 4;
export const INVOCATION_USD = 0.6 / 1_000_000;

export type CronBudgetEntry = {
  at: string;
  outcome: string;
  durationMs: number;
  estimatedUsd: number;
};

export type CronBudgetDebitResult =
  | { admit: true; month: string; id: string | number | null; spentUsd: number; budgetUsd: number }
  | { admit: false; reason: "BUDGET_STOPPED" | "BUDGET_UNVERIFIED"; month: string; spentUsd: number | null; budgetUsd: number };

export type CronBudgetStore = {
  listMonth(month: string): Promise<CronBudgetEntry[] | null>;
  append(month: string, entry: CronBudgetEntry): Promise<boolean>;
  /**
   * Atomically refuse or persist a worst-case debit. Must serialize concurrent
   * callers for the same month so two ticks cannot both admit against one remaining slot.
   */
  tryDebit(input: { month: string; budgetUsd: number; entry: CronBudgetEntry }): Promise<
    | { admit: true; id: string | number | null; spentUsd: number }
    | { admit: false; reason: "BUDGET_STOPPED" | "BUDGET_UNVERIFIED"; spentUsd: number | null }
  >;
  /** Optional: update the debit row's outcome after the tick. Must not add a second estimatedUsd. */
  finalizeDebit?(id: string | number, outcome: string, durationMs: number): Promise<boolean>;
};

export type CronBudgetDecision =
  | { admit: true; month: string; spentUsd: number; remainingUsd: number; nextEstimateUsd: number; budgetUsd: number }
  | { admit: false; reason: "BUDGET_STOPPED" | "BUDGET_UNVERIFIED"; month: string; spentUsd: number | null; budgetUsd: number };

export function utcMonth(nowMs: number): string {
  const d = new Date(nowMs);
  if (!Number.isFinite(nowMs)) return "";
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** Env may only lower the USD 1 cap. Invalid or higher values are ignored. */
export function monthlyBudgetUsd(env: Record<string, string | undefined> = {}): number {
  const raw = env.SUPPLY_CRON_MONTHLY_BUDGET_USD;
  if (raw === undefined || raw === "") return SUPPLY_CRON_MONTHLY_BUDGET_USD;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0 || n > SUPPLY_CRON_MONTHLY_BUDGET_USD) return SUPPLY_CRON_MONTHLY_BUDGET_USD;
  return n;
}

export function worstCaseUsdForDuration(durationSeconds: number): number {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return INVOCATION_USD;
  const s = durationSeconds;
  return INVOCATION_USD + (s / 3600) * GRU1_CPU_USD_PER_H + (s / 3600) * WORST_MEMORY_GB * GRU1_MEM_USD_PER_GB_H;
}

/** Ceil to whole seconds, at least 1 s, at most maxDuration — never under-count a tick. */
export function conservativeEstimateUsd(durationMs: number, maxDurationS = CRON_BUDGET_MAX_DURATION_S): number {
  if (!Number.isFinite(durationMs) || durationMs < 0 || !Number.isFinite(maxDurationS) || maxDurationS <= 0) {
    return worstCaseUsdForDuration(CRON_BUDGET_MAX_DURATION_S);
  }
  const seconds = Math.min(maxDurationS, Math.max(1, Math.ceil(durationMs / 1000)));
  return worstCaseUsdForDuration(seconds);
}

export function sumEstimatedUsd(entries: CronBudgetEntry[]): number | null {
  let sum = 0;
  for (const e of entries) {
    if (!Number.isFinite(e.estimatedUsd) || e.estimatedUsd < 0) return null;
    sum += e.estimatedUsd;
    if (!Number.isFinite(sum)) return null;
  }
  return sum;
}

export async function admitCronBudget(input: {
  nowMs: number;
  store: CronBudgetStore;
  env?: Record<string, string | undefined>;
  maxDurationS?: number;
}): Promise<CronBudgetDecision> {
  const month = utcMonth(input.nowMs);
  const budgetUsd = monthlyBudgetUsd(input.env);
  const nextEstimateUsd = worstCaseUsdForDuration(input.maxDurationS ?? CRON_BUDGET_MAX_DURATION_S);
  if (!month) return { admit: false, reason: "BUDGET_UNVERIFIED", month: "", spentUsd: null, budgetUsd };
  let rows: CronBudgetEntry[] | null;
  try {
    rows = await input.store.listMonth(month);
  } catch {
    return { admit: false, reason: "BUDGET_UNVERIFIED", month, spentUsd: null, budgetUsd };
  }
  if (!rows) return { admit: false, reason: "BUDGET_UNVERIFIED", month, spentUsd: null, budgetUsd };
  const spentUsd = sumEstimatedUsd(rows);
  if (spentUsd === null) return { admit: false, reason: "BUDGET_UNVERIFIED", month, spentUsd: null, budgetUsd };
  const remainingUsd = budgetUsd - spentUsd;
  if (!Number.isFinite(remainingUsd) || remainingUsd < nextEstimateUsd) {
    return { admit: false, reason: "BUDGET_STOPPED", month, spentUsd, budgetUsd };
  }
  return { admit: true, month, spentUsd, remainingUsd, nextEstimateUsd, budgetUsd };
}

export async function recordCronBudget(input: {
  nowMs: number;
  store: CronBudgetStore;
  outcome: string;
  durationMs: number;
  maxDurationS?: number;
}): Promise<boolean> {
  const month = utcMonth(input.nowMs);
  if (!month) return false;
  const entry: CronBudgetEntry = {
    at: new Date(input.nowMs).toISOString(),
    outcome: input.outcome,
    durationMs: input.durationMs,
    estimatedUsd: conservativeEstimateUsd(input.durationMs, input.maxDurationS),
  };
  try {
    return await input.store.append(month, entry);
  } catch {
    return false;
  }
}

/** Persist the worst-case debit with admission. Fail closed. Never a substitute for tryDebit. */
export async function debitCronBudget(input: {
  nowMs: number;
  store: CronBudgetStore;
  env?: Record<string, string | undefined>;
  maxDurationS?: number;
  outcome?: string;
}): Promise<CronBudgetDebitResult> {
  const month = utcMonth(input.nowMs);
  const budgetUsd = monthlyBudgetUsd(input.env);
  if (!month || typeof input.store.tryDebit !== "function") {
    return { admit: false, reason: "BUDGET_UNVERIFIED", month, spentUsd: null, budgetUsd };
  }
  const maxDurationS = input.maxDurationS ?? CRON_BUDGET_MAX_DURATION_S;
  const entry: CronBudgetEntry = {
    at: new Date(input.nowMs).toISOString(),
    outcome: input.outcome ?? "DEBITED",
    durationMs: Math.round(maxDurationS * 1000),
    estimatedUsd: worstCaseUsdForDuration(maxDurationS),
  };
  try {
    const result = await input.store.tryDebit({ month, budgetUsd, entry });
    if (result.admit) return { admit: true, month, id: result.id, spentUsd: result.spentUsd, budgetUsd };
    return { admit: false, reason: result.reason, month, spentUsd: result.spentUsd, budgetUsd };
  } catch {
    return { admit: false, reason: "BUDGET_UNVERIFIED", month, spentUsd: null, budgetUsd };
  }
}
