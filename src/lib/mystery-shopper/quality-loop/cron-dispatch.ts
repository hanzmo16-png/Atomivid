// Vercel Cron → GitHub repository_dispatch «aql-tick» (#320 B). Replaces the throttled GitHub `schedule:`.
// One dispatch per 30-minute slot. Off unless AQL_CRON_ENABLED === "true". The token is never logged or returned.
export const AQL_SLOT_MS = 30 * 60 * 1000;
export const AQL_EVENT_TYPE = "aql-tick";
export const AQL_WORKFLOW_FILE = "mystery-shopper.yml";

export type CronDispatchResult =
  | { outcome: "DISABLED" | "NOT_CONFIGURED" }
  | { outcome: "SKIPPED_DUPLICATE" | "SKIPPED_IN_PROGRESS" | "SKIPPED_DAILY_CAP"; slot: string }
  | { outcome: "DISPATCHED"; slot: string }
  | { outcome: "ERROR"; slot: string; stage: "list-runs" | "dispatch"; status: number };

const LOOP_EVENTS = new Set(["repository_dispatch", "schedule", "workflow_dispatch", "deployment_status"]);

export function slotStart(now: Date): Date {
  return new Date(Math.floor(now.getTime() / AQL_SLOT_MS) * AQL_SLOT_MS);
}

type Run = { event?: string; status?: string; created_at?: string; display_title?: string };
type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{ status: number; json(): Promise<unknown> }>;

export const AQL_DEFAULT_MAX_PER_DAY = 48;
const FETCH_TIMEOUT_MS = 2500;

export async function dispatchAqlTick(input: {
  env: Record<string, string | undefined>; now: Date; fetch: Fetch;
}): Promise<CronDispatchResult> {
  const { env, now } = input;
  if (env.AQL_CRON_ENABLED !== "true") return { outcome: "DISABLED" };
  const token = env.AQL_DISPATCH_TOKEN, repo = env.AQL_DISPATCH_REPO;
  if (!token || !repo || !/^[\w.-]+\/[\w.-]+$/.test(repo)) return { outcome: "NOT_CONFIGURED" };
  // Absent/invalid → default; a valid value (including 0) can only LOWER the cap.
  const raw = env.AQL_CRON_MAX_PER_DAY?.trim() ?? "";
  const cap = /^\d+$/.test(raw) ? Math.min(AQL_DEFAULT_MAX_PER_DAY, Number(raw)) : AQL_DEFAULT_MAX_PER_DAY;
  const start = slotStart(now), slot = start.toISOString();
  const headers = {
    authorization: `Bearer ${token}`, accept: "application/vnd.github+json",
    "x-github-api-version": "2022-11-28", "user-agent": "atomivid-aql-cron",
  };
  const api = `https://api.github.com/repos/${repo}`;
  const since = new Date(now.getTime() - 24 * 3600 * 1000).toISOString();
  // One read covers dedupe (this slot), the daily hard cap (last 24 h) and in-flight runs.
  const list = await input.fetch(
    `${api}/actions/workflows/${AQL_WORKFLOW_FILE}/runs?event=repository_dispatch&per_page=100&created=%3E%3D${encodeURIComponent(since)}`,
    { method: "GET", headers, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (list.status !== 200) return { outcome: "ERROR", slot, stage: "list-runs", status: list.status };
  const runs = ((await list.json()) as { workflow_runs?: Run[] }).workflow_runs ?? [];
  if (runs.some(r => r.created_at && Date.parse(r.created_at) >= start.getTime()))
    return { outcome: "SKIPPED_DUPLICATE", slot };
  if (runs.filter(r => r.display_title === AQL_EVENT_TYPE || r.event === "repository_dispatch").length >= cap)
    return { outcome: "SKIPPED_DAILY_CAP", slot };
  // Only an active run that can execute the quality-loop job blocks the tick (it shares the cycle lease):
  // aql-tick / repository_dispatch, schedule, workflow_dispatch (operator) and deployment_status. Pull-request
  // and other CI runs of the same workflow file never run the loop, so they must not skip a slot (#320).
  for (const status of ["queued", "in_progress"] as const) {
    const active = await input.fetch(`${api}/actions/workflows/${AQL_WORKFLOW_FILE}/runs?status=${status}&per_page=100`,
      { method: "GET", headers, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (active.status !== 200) return { outcome: "ERROR", slot, stage: "list-runs", status: active.status };
    const body = (await active.json()) as { total_count?: unknown; workflow_runs?: Run[] };
    const page = Array.isArray(body.workflow_runs) ? body.workflow_runs : null;
    // Unknown or more than one page: cannot prove no loop run is active → stay conservative.
    if (!page || typeof body.total_count !== "number" || body.total_count > page.length) return { outcome: "SKIPPED_IN_PROGRESS", slot };
    if (page.some(r => typeof r.event !== "string" || LOOP_EVENTS.has(r.event))) return { outcome: "SKIPPED_IN_PROGRESS", slot };
  }
  const res = await input.fetch(`${api}/dispatches`, {
    method: "POST", headers: { ...headers, "content-type": "application/json" }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    body: JSON.stringify({ event_type: AQL_EVENT_TYPE, client_payload: { slot, source: "vercel-cron" } }),
  });
  return res.status === 204 ? { outcome: "DISPATCHED", slot } : { outcome: "ERROR", slot, stage: "dispatch", status: res.status };
}
