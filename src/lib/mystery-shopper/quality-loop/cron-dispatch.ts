// Retired #366 compatibility exports. The sole authority is native GitHub on.schedule.
// Even queued requests with valid legacy bindings cannot dispatch from this tombstone.
export const AQL_SLOT_MS = 30 * 60 * 1000;
export const AQL_EVENT_TYPE = "aql-tick";
export const AQL_WORKFLOW_FILE = "mystery-shopper.yml";

export type CronDispatchResult =
  | { outcome: "RETIRED" | "DISABLED" | "NOT_CONFIGURED" }
  | { outcome: "SKIPPED_DUPLICATE" | "SKIPPED_IN_PROGRESS" | "SKIPPED_DAILY_CAP"; slot: string }
  | { outcome: "DISPATCHED"; slot: string }
  | { outcome: "ERROR"; slot: string; stage: "list-runs" | "dispatch"; status: number };


export function slotStart(now: Date): Date {
  return new Date(Math.floor(now.getTime() / AQL_SLOT_MS) * AQL_SLOT_MS);
}

type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{ status: number; json(): Promise<unknown> }>;

export const AQL_DEFAULT_MAX_PER_DAY = 48;

export async function dispatchAqlTick(input: {
  env: Record<string, string | undefined>; now: Date; fetch: Fetch;
}): Promise<CronDispatchResult> {
  // Kept as a tombstone for old imports. Never dispatch, even with valid legacy bindings.
  // The sole authority is the native on.schedule workflow.
  void input;
  return { outcome: "RETIRED" };
}
