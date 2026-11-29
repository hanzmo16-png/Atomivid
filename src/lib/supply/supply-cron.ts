/** Vercel Cron for provider balance observations. Off unless SUPPLY_CRON_ENABLED === "true".
 * Reuses CRON_SECRET and monitorSupply; never logs secrets, amounts or provider payloads.
 * When enabled, a verifiable monthly budget gate must admit the tick first (t1023u). */
import {
  admitCronBudget,
  conservativeEstimateUsd,
  recordCronBudget,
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
  const nowMs = input.nowMs ?? Date.now();
  const started = nowMs;
  const decision = await admitCronBudget({ nowMs, store: input.budget, env: input.env, maxDurationS: SUPPLY_CRON_MAX_DURATION_S });
  if (!decision.admit) {
    const durationMs = Math.max(0, (input.nowMs ?? Date.now()) - started);
    await recordCronBudget({ nowMs: input.nowMs ?? Date.now(), store: input.budget, outcome: decision.reason, durationMs });
    if (decision.reason === "BUDGET_STOPPED") {
      return { outcome: "BUDGET_STOPPED", month: decision.month, spentUsd: decision.spentUsd, budgetUsd: decision.budgetUsd };
    }
    return { outcome: "BUDGET_UNVERIFIED" };
  }
  try {
    const result = await input.monitor();
    const resumed = input.env.SUPPLY_RESUME_ENABLED === "true" && input.resume ? await input.resume() : 0;
    const ended = Date.now();
    const recorded = await recordCronBudget({ nowMs: ended, store: input.budget, outcome: "OBSERVED", durationMs: ended - started });
    if (!recorded) return { outcome: "ERROR", stage: "budget_record" };
    return { outcome: "OBSERVED", providers: result.states.length, pendingAlerts: result.pendingAlerts, resumed };
  } catch {
    const ended = Date.now();
    await recordCronBudget({ nowMs: ended, store: input.budget, outcome: "ERROR", durationMs: ended - started });
    return { outcome: "ERROR", stage: "monitor" };
  }
}

export { conservativeEstimateUsd };
