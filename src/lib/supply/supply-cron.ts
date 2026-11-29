/** Vercel Cron for provider balance observations. Off unless SUPPLY_CRON_ENABLED === "true".
 * Reuses CRON_SECRET and monitorSupply; never logs secrets, amounts or provider payloads. */
export const SUPPLY_CRON_MAX_DURATION_S = 15;

export type SupplyCronOutcome =
  | { outcome: "DISABLED" }
  | { outcome: "OBSERVED"; providers: number; pendingAlerts: number; resumed: number }
  | { outcome: "ERROR"; stage: "monitor" };

export function supplyCronEnabled(env: Record<string, string | undefined>): boolean {
  return env.SUPPLY_CRON_ENABLED === "true";
}

export async function runSupplyCron(input: {
  env: Record<string, string | undefined>;
  monitor: () => Promise<{ states: { provider: string }[]; pendingAlerts: number }>;
  resume?: () => Promise<number>;
}): Promise<SupplyCronOutcome> {
  if (!supplyCronEnabled(input.env)) return { outcome: "DISABLED" };
  try {
    const result = await input.monitor();
    const resumed = input.env.SUPPLY_RESUME_ENABLED === "true" && input.resume ? await input.resume() : 0;
    return { outcome: "OBSERVED", providers: result.states.length, pendingAlerts: result.pendingAlerts, resumed };
  } catch {
    return { outcome: "ERROR", stage: "monitor" };
  }
}
