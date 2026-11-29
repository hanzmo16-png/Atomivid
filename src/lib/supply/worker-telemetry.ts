import type { SentinelTelemetry } from "./sentinel";

/**
 * Real worker telemetry for the Resource Sentinel (#320 blocker 1–4: WORKER_CAPACITY_UNVERIFIED).
 * The render/audio/podcast workers are GitHub Actions runs, so live occupancy is the number of queued or
 * running runs of those workflows, read from the GitHub API. Read-only; the token is never returned.
 * Any failed or partial read yields verified=false (UNKNOWN), never a guessed number.
 */
// Production workers sharing __global__.max_concurrent (documentary-script counts against it, see
// 20261006180218_durable_documentary_script_jobs.sql). CI/test pipelines (e.g. audio-podcast-studio.yml) are excluded.
export const WORKER_WORKFLOWS = ["render.yml", "documentary-script.yml", "audio-studio-worker.yml", "podcast-video.yml"] as const;
type Fetch = (url: string, init: { headers: Record<string, string>; signal?: AbortSignal }) => Promise<{ status: number; json(): Promise<unknown> }>;

export async function readWorkerTelemetry(input: {
  repo: string | undefined; token: string | undefined; limit: number; now: number; fetch: Fetch;
}): Promise<SentinelTelemetry> {
  const checked_at = new Date(input.now).toISOString();
  const unknown: SentinelTelemetry = { resource: "workers", verified: false, checked_at, used: null, limit: null, unit: "workers" };
  if (!input.repo || !/^[\w.-]+\/[\w.-]+$/.test(input.repo) || !input.token || !Number.isSafeInteger(input.limit) || input.limit <= 0) return unknown;
  const headers = { authorization: `Bearer ${input.token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "atomivid-sentinel" };
  // Run identities, not summed totals: a run moving queued → in_progress between the two reads counts once.
  const ids = new Set<number>();
  try {
    for (const wf of WORKER_WORKFLOWS) for (const status of ["queued", "in_progress"] as const) {
      const res = await input.fetch(`https://api.github.com/repos/${input.repo}/actions/workflows/${wf}/runs?status=${status}&per_page=100`,
        { headers, signal: AbortSignal.timeout(3000) });
      if (res.status !== 200) return unknown;
      const body = await res.json() as { total_count?: unknown; workflow_runs?: unknown };
      const runs = body.workflow_runs;
      // More runs than one page, or a malformed body, cannot be identified → UNKNOWN (never a guessed count).
      if (!Array.isArray(runs) || typeof body.total_count !== "number" || body.total_count !== runs.length) return unknown;
      for (const r of runs) { const id = (r as { id?: unknown }).id; if (typeof id !== "number" || !Number.isSafeInteger(id)) return unknown; ids.add(id); }
    }
  } catch { return unknown; }
  const used = ids.size;
  return { resource: "workers", verified: true, checked_at, used, limit: input.limit, unit: "workers" };
}
