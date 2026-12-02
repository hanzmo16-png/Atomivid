/** Exact-source evidence lookup. Never uses the degraded server-side SHA/status index. */
import { pathToFileURL } from 'node:url';
const REPO = 'hanzmo16-png/Atomivid';
const EVIDENCE_WORKFLOW_PATH = '.github/workflows/grok-isolated-acceptance.yml';
const API = `https://api.github.com/repos/${REPO}`;
const shaPattern = /^[a-f0-9]{40}$/;
const object = v => !!v && typeof v === 'object' && !Array.isArray(v);
function identity(run, sha) {
  return object(run) && Number.isSafeInteger(run.id) && run.id > 0
    && run.head_sha === sha && run.path === EVIDENCE_WORKFLOW_PATH
    && ['push', 'workflow_dispatch'].includes(run.event)
    && run.repository?.full_name === REPO && run.repository?.private === false
    && run.head_repository?.full_name === REPO
    && run.html_url === `https://github.com/${REPO}/actions/runs/${run.id}`
    && Number.isSafeInteger(run.run_attempt) && run.run_attempt > 0;
}
/** Metadata only. No arbitrary URL, artifact, queue, provider or financial request. */
export async function locateIsolatedSource(sha, { token, fetchImpl = fetch } = {}) {
  if (!shaPattern.test(sha || '') || typeof token !== 'string' || !token) throw Error('ISOLATED_SOURCE_INPUT_INVALID');
  const read = async suffix => {
    const response = await fetchImpl(API + suffix, {
      redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(10_000),
      headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28', 'cache-control': 'no-cache' },
    });
    if (!response.ok) throw Error('ISOLATED_SOURCE_METADATA_UNAVAILABLE');
    return response.json();
  };
  const candidates = new Map();
  for (let page = 1; page <= 3; page++) {
    const data = await read(`/actions/workflows/grok-isolated-acceptance.yml/runs?per_page=100&page=${page}`);
    if (!object(data) || !Array.isArray(data.workflow_runs) || data.workflow_runs.length > 100) throw Error('ISOLATED_SOURCE_METADATA_INVALID');
    for (const run of data.workflow_runs) if (identity(run, sha)) candidates.set(run.id, run);
    if (data.workflow_runs.length < 100) break;
  }
  // Never select an older favorable run over a newer failure/in-progress run of the same source.
  const selected = [...candidates.values()].sort((a, b) => b.id - a.id)[0];
  if (!selected || selected.status !== 'completed' || selected.conclusion !== 'success') return null;
  const verified = await read(`/actions/runs/${selected.id}`);
  if (!identity(verified, sha) || verified.id !== selected.id || verified.event !== selected.event
    || verified.run_attempt !== selected.run_attempt || verified.status !== 'completed' || verified.conclusion !== 'success') return null;
  return String(verified.id);
}
/** A deployment can precede its exact-source producer by seconds. Retry only metadata;
 * never rerun a producer, accept an older success, or download an artifact twice.
 * Fixed at three lookups and at most20s sleep; existing10s request timeouts remain.
 * Transport/auth/invalid-input errors propagate immediately, not as readiness delays. */
export async function waitForIsolatedSource(sha, { pause = ms => new Promise(resolve => setTimeout(resolve, ms)), ...options } = {}) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const id = await locateIsolatedSource(sha, options);
    if (id) return id;
    if (attempt < 2) await pause(10_000);
  }
  return null;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const id = await waitForIsolatedSource(process.argv[2], { token: process.env.GH_TOKEN || process.env.GITHUB_TOKEN });
    if (id) process.stdout.write(`${id}\n`);
    else process.stderr.write('ISOLATED_SOURCE_NOT_READY\n');
  } catch {
    process.stderr.write('ISOLATED_SOURCE_LOOKUP_UNAVAILABLE\n');
    process.exitCode = 1;
  }
}
