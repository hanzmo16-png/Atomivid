/** Vercel Cron for provider balance observations. Off unless SUPPLY_CRON_ENABLED === "true".
 * Reuses CRON_SECRET and monitorSupply; never logs secrets, amounts or provider payloads.
 * When enabled, a verifiable monthly budget gate must admit the tick first (t1023u). */
import {
  conservativeEstimateUsd,
  debitCronBudget,
  type CronBudgetStore,
} from "./cron-budget";

export const SUPPLY_CRON_MAX_DURATION_S = 1;

export type SupplyCronOutcome =
  | { outcome: "DISABLED" }
  | { outcome: "BUDGET_STOPPED"; month: string; spentUsd: number | null; budgetUsd: number }
  | { outcome: "BUDGET_UNVERIFIED" }
  | { outcome: "OBSERVED"; providers: number; pendingAlerts: number; resumed: number }
  | { outcome: "ERROR"; stage: "monitor" | "budget_record" };

export function supplyCronEnabled(env: Record<string, string | undefined>): boolean {
  return env.SUPPLY_CRON_ENABLED === "true";
}

export async function runSupplyCron(input: {
  env: Record<string, string | undefined>;
  monitor: () => Promise<{ states: { provider: string }[]; pendingAlerts: number }>;
  resume?: () => Promise<number>;
  budget?: CronBudgetStore;
  nowMs?: number;
}): Promise<SupplyCronOutcome> {
  if (!supplyCronEnabled(input.env)) return { outcome: "DISABLED" };
  // No automatic retries: a second monitor() would double provider/API and budget use.
  if (!input.budget) return { outcome: "BUDGET_UNVERIFIED" };
  const budget = input.budget;
  const nowMs = input.nowMs ?? Date.now();
  const started = nowMs;
  // Debit first. A later append must not be what admits the tick: if this fails, monitor never runs.
  const decision = await debitCronBudget({ nowMs, store: budget, env: input.env, maxDurationS: SUPPLY_CRON_MAX_DURATION_S });
  if (!decision.admit) {
    if (decision.reason === "BUDGET_STOPPED") {
      return { outcome: "BUDGET_STOPPED", month: decision.month, spentUsd: decision.spentUsd, budgetUsd: decision.budgetUsd };
    }
    return { outcome: "BUDGET_UNVERIFIED" };
  }
  const finalize = async (outcome: string, ended: number) => {
    if (decision.id == null || typeof budget.finalizeDebit !== "function") return;
    try { await budget.finalizeDebit(decision.id, outcome, Math.max(0, ended - started)); } catch { /* debit already counts */ }
  };
  try {
    const result = await input.monitor();
    const resumed = input.env.SUPPLY_RESUME_ENABLED === "true" && input.resume ? await input.resume() : 0;
    const ended = Date.now();
    await finalize("OBSERVED", ended);
    return { outcome: "OBSERVED", providers: result.states.length, pendingAlerts: result.pendingAlerts, resumed };
  } catch {
    await finalize("ERROR", Date.now());
    return { outcome: "ERROR", stage: "monitor" };
  }
}

export { conservativeEstimateUsd };
