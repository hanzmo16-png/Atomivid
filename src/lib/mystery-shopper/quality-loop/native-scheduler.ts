/** Authentic Actions event provenance and the existing half-hour CAS identity.
 * No clock dispatch, provider call, secret lookup or new queue. */
export const AQL_REPOSITORY = 'hanzmo16-png/Atomivid';
export const AQL_WORKFLOW_PATH = '.github/workflows/mystery-shopper.yml';
export const AQL_AUTOMATIC_DAILY_CAP = 48;
const HALF_HOUR_MS = 30 * 60_000, OFFSET_MS = 23 * 60_000;
const EVENTS = ['schedule', 'workflow_dispatch', 'deployment_status'] as const;
export type ActualRunEvent = typeof EVENTS[number];
export type RunProvenance = {
  proof: 'GITHUB_ACTIONS_API'; event: ActualRunEvent; repository: string;
  workflowPath: typeof AQL_WORKFLOW_PATH; runId: string; runAttempt: number;
  createdAt: string; sha: string;
};
export type RunIdentity = { id: string; trigger: ActualRunEvent; provenance: RunProvenance };
type Env = Record<string, string | undefined>;
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const positiveId = (v: unknown): v is string => typeof v === 'string' && /^[1-9]\d*$/.test(v) && Number.isSafeInteger(Number(v));
const sha = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{40}$/.test(v);
export function exactTimestamp(value: unknown): number {
  if (typeof value !== 'string') return NaN;
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,3}))?Z$/.exec(value);
  if (!m) return NaN;
  const n = Date.parse(value);
  return Number.isFinite(n) && new Date(n).toISOString() === `${m[1]}.${(m[2] || '').padEnd(3, '0')}Z` ? n : NaN;
}
/** The registered :23/:53 clock maps to existing :00/:30 cron-slot IDs.
 * Uses immutable GitHub created_at, never runner start/time or an asserted payload slot.
 * This identity does not claim that GitHub delivered the nominal slot on time. */
export function nativeSlot(createdAt: string): string {
  const at = exactTimestamp(createdAt);
  if (!Number.isFinite(at)) throw Error('SCHEDULER_TIMESTAMP_INVALID');
  return new Date(Math.floor((at - OFFSET_MS) / HALF_HOUR_MS) * HALF_HOUR_MS).toISOString();
}
export function validRunProvenance(value: unknown): value is RunProvenance {
  if (!object(value)) return false;
  return value.proof === 'GITHUB_ACTIONS_API' && EVENTS.includes(value.event as ActualRunEvent)
    && typeof value.repository === 'string' && value.repository.toLowerCase() === AQL_REPOSITORY.toLowerCase()
    && value.workflowPath === AQL_WORKFLOW_PATH && positiveId(value.runId)
    && Number.isSafeInteger(value.runAttempt) && Number(value.runAttempt) >= 1
    && Number.isFinite(exactTimestamp(value.createdAt)) && sha(value.sha);
}
/** Pure validator. The only caller that may create provenance passes an authenticated
 * response from the exact, fixed GitHub Actions run endpoint below. */
export function identityFromGitHubRun(env: Env, value: unknown, now: number): RunIdentity {
  const event = env.AQL_TRIGGER;
  if (!EVENTS.includes(event as ActualRunEvent) || (env.GITHUB_EVENT_NAME && env.GITHUB_EVENT_NAME !== event)) throw Error('SCHEDULER_EVENT_NOT_ALLOWED');
  if (!positiveId(env.GITHUB_RUN_ID) || !sha(env.GITHUB_SHA) || env.GITHUB_REPOSITORY?.toLowerCase() !== AQL_REPOSITORY.toLowerCase()) throw Error('SCHEDULER_RUN_IDENTITY_INVALID');
  const run = object(value) ? value : {}, repo = object(run.repository) ? run.repository : {}, headRepo = object(run.head_repository) ? run.head_repository : {};
  if (String(run.id) !== env.GITHUB_RUN_ID || run.event !== event || run.head_sha !== env.GITHUB_SHA
    || run.path !== AQL_WORKFLOW_PATH || typeof repo.full_name !== 'string' || repo.full_name.toLowerCase() !== AQL_REPOSITORY.toLowerCase()
    || repo.private !== false || typeof headRepo.full_name !== 'string' || headRepo.full_name.toLowerCase() !== AQL_REPOSITORY.toLowerCase()
    || run.html_url !== `https://github.com/${AQL_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`
    || !Number.isSafeInteger(run.run_attempt) || Number(run.run_attempt) < 1
    || (env.GITHUB_RUN_ATTEMPT && String(run.run_attempt) !== env.GITHUB_RUN_ATTEMPT)) throw Error('SCHEDULER_RUN_METADATA_MISMATCH');
  const created = exactTimestamp(run.created_at);
  if (!Number.isFinite(now) || !Number.isFinite(created) || created > now) throw Error('SCHEDULER_TIMESTAMP_INVALID');
  if (event === 'schedule' && (!env.AQL_DEFAULT_BRANCH || run.head_branch !== env.AQL_DEFAULT_BRANCH
    || env.GITHUB_REF !== `refs/heads/${env.AQL_DEFAULT_BRANCH}`)) throw Error('SCHEDULER_DEFAULT_BRANCH_UNVERIFIED');
  if (event === 'deployment_status' && (!positiveId(env.AQL_DEPLOYMENT_ID) || !sha(env.AQL_EXPECTED_SHA) || env.AQL_DEPLOYMENT_STATE !== 'success')) throw Error('DEPLOYMENT_NOT_VERIFIED');
  const provenance: RunProvenance = { proof: 'GITHUB_ACTIONS_API', event: event as ActualRunEvent, repository: AQL_REPOSITORY,
    workflowPath: AQL_WORKFLOW_PATH, runId: env.GITHUB_RUN_ID, runAttempt: Number(run.run_attempt), createdAt: new Date(created).toISOString(), sha: env.GITHUB_SHA };
  const id = event === 'schedule' ? `cron-${nativeSlot(provenance.createdAt)}` : event === 'workflow_dispatch' ? `manual-${env.GITHUB_RUN_ID}` : `deployment-${env.AQL_DEPLOYMENT_ID}-${env.AQL_EXPECTED_SHA}`;
  return { id, trigger: event as ActualRunEvent, provenance };
}
export async function readRunIdentity(env: Env, request: typeof fetch = fetch, now: () => number = Date.now): Promise<RunIdentity> {
  // Reject the retired transport before any HTTP, even if it asserts a valid-looking slot.
  if (!EVENTS.includes(env.AQL_TRIGGER as ActualRunEvent)) throw Error('SCHEDULER_EVENT_NOT_ALLOWED');
  if (env.GITHUB_REPOSITORY?.toLowerCase() !== AQL_REPOSITORY.toLowerCase() || !positiveId(env.GITHUB_RUN_ID) || !env.GITHUB_TOKEN) throw Error('SCHEDULER_RUN_IDENTITY_INVALID');
  const response = await request(`https://api.github.com/repos/${AQL_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`, {
    headers: { authorization: `Bearer ${env.GITHUB_TOKEN}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' },
    cache: 'no-store', signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw Error('SCHEDULER_RUN_METADATA_UNAVAILABLE');
  let value: unknown; try { value = await response.json(); } catch { throw Error('SCHEDULER_RUN_METADATA_UNAVAILABLE'); }
  return identityFromGitHubRun(env, value, now());
}
/** Preserve old native-run replays as well as legacy external cron slots. Never rewrite history. */
export function replayIdentity(cycles: unknown, identity: RunIdentity): string {
  if (!Array.isArray(cycles)) throw Error('SCHEDULER_HISTORY_UNVERIFIED');
  if (identity.trigger !== 'schedule') return identity.id;
  const oldNativeId = `schedule-${identity.provenance.runId}`;
  return cycles.some(c => object(c) && c.id === oldNativeId) ? oldNativeId : identity.id;
}
/** Admission is evaluated in the existing CAS mutation, including every conflict retry.
 * A replay is checked before this function; it never consumes a new daily allowance. */
export function assertAutomaticDailyCap(cycles: unknown, at: string, rawLimit?: string): void {
  const raw=rawLimit?.trim();
  if (rawLimit!==undefined && (!/^\d+$/.test(raw||'') || !Number.isSafeInteger(Number(raw)))) throw Error('SCHEDULER_CAP_UNVERIFIED');
  const cap=rawLimit===undefined ? AQL_AUTOMATIC_DAILY_CAP : Math.min(AQL_AUTOMATIC_DAILY_CAP,Number(raw));
  const now = exactTimestamp(at);
  if (!Array.isArray(cycles) || !Number.isFinite(now)) throw Error('SCHEDULER_HISTORY_UNVERIFIED');
  let count = 0, oldest = Infinity;
  for (const c of cycles) {
    if (!object(c) || !Number.isFinite(exactTimestamp(c.startedAt))) throw Error('SCHEDULER_HISTORY_UNVERIFIED');
    const started = exactTimestamp(c.startedAt); if (started > now) throw Error('SCHEDULER_HISTORY_UNVERIFIED');
    oldest = Math.min(oldest, started);
    if (c.scope !== 'fixture' && c.trigger === 'schedule' && started > now - 24 * 3600_000) count++;
  }
  if (cycles.length >= 96 && oldest > now - 24 * 3600_000) throw Error('SCHEDULER_HISTORY_UNVERIFIED');
  if (count >= cap) throw Error('SCHEDULER_DAILY_CAP');
}
/** A provenance claim is never inferred from the normalized historical trigger alone. */
export function isVerifiedNativeCycle(c: { id: string; trigger: string; runnerSha: string; url: string; scope?: string; provenance?: RunProvenance }): boolean {
  const p = c.provenance;
  return c.scope === 'authenticated-readonly' && validRunProvenance(p) && p.event === 'schedule' && c.trigger === 'schedule' && p.sha === c.runnerSha
    && c.url === `https://github.com/${p.repository}/actions/runs/${p.runId}` && c.id === `cron-${nativeSlot(p.createdAt)}`;
}
