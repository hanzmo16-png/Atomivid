// Vercel Cron → GitHub repository_dispatch «aql-tick» (#320 B). Replaces the throttled GitHub `schedule:`.
// One dispatch per 30-minute slot. Off unless AQL_CRON_ENABLED === "true". The token is never logged or returned.
export const AQL_SLOT_MS = 30 * 60 * 1000;
export const AQL_EVENT_TYPE = "aql-tick";
export const AQL_WORKFLOW_FILE = "mystery-shopper.yml";

export type CronDispatchResult =
  | { outcome: "DISABLED" | "NOT_CONFIGURED" }
  | { outcome: "SKIPPED_DUPLICATE" | "SKIPPED_IN_PROGRESS"; slot: string }
  | { outcome: "DISPATCHED"; slot: string }
  | { outcome: "ERROR"; slot: string; stage: "list-runs" | "dispatch"; status: number };

export function slotStart(now: Date): Date {
  return new Date(Math.floor(now.getTime() / AQL_SLOT_MS) * AQL_SLOT_MS);
}

type Run = { event?: string; status?: string; created_at?: string; display_title?: string };
type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<{ status: number; json(): Promise<unknown> }>;

export async function dispatchAqlTick(input: {
  env: Record<string, string | undefined>; now: Date; fetch: Fetch;
}): Promise<CronDispatchResult> {
  const { env, now } = input;
  if (env.AQL_CRON_ENABLED !== "true") return { outcome: "DISABLED" };
  const token = env.AQL_DISPATCH_TOKEN, repo = env.AQL_DISPATCH_REPO;
  if (!token || !repo || !/^[\w.-]+\/[\w.-]+$/.test(repo)) return { outcome: "NOT_CONFIGURED" };
  const start = slotStart(now), slot = start.toISOString();
  const headers = {
    authorization: `Bearer ${token}`, accept: "application/vnd.github+json",
    "x-github-api-version": "2022-11-28", "user-agent": "atomivid-aql-cron",
  };
  const api = `https://api.github.com/repos/${repo}`;
  // Dedupe: any repository_dispatch run created in this slot, or any AQL run still queued/running.
  const list = await input.fetch(
    `${api}/actions/workflows/${AQL_WORKFLOW_FILE}/runs?event=repository_dispatch&per_page=20&created=%3E%3D${encodeURIComponent(slot)}`,
    { method: "GET", headers });
  if (list.status !== 200) return { outcome: "ERROR", slot, stage: "list-runs", status: list.status };
  const runs = ((await list.json()) as { workflow_runs?: Run[] }).workflow_runs ?? [];
  const inSlot = runs.filter(r => r.created_at && Date.parse(r.created_at) >= start.getTime());
  if (inSlot.some(r => r.display_title?.includes(AQL_EVENT_TYPE) || r.event === "repository_dispatch"))
    return { outcome: "SKIPPED_DUPLICATE", slot };
  const active = await input.fetch(
    `${api}/actions/workflows/${AQL_WORKFLOW_FILE}/runs?status=in_progress&per_page=1`, { method: "GET", headers });
  if (active.status === 200 && (((await active.json()) as { total_count?: number }).total_count ?? 0) > 0)
    return { outcome: "SKIPPED_IN_PROGRESS", slot };
  const res = await input.fetch(`${api}/dispatches`, {
    method: "POST", headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ event_type: AQL_EVENT_TYPE, client_payload: { slot, source: "vercel-cron" } }),
  });
  return res.status === 204 ? { outcome: "DISPATCHED", slot } : { outcome: "ERROR", slot, stage: "dispatch", status: res.status };
}
