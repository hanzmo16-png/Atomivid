import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { locateIsolatedSource } from './isolated-source.mjs';
const SHA = 'a'.repeat(40), REPO = 'hanzmo16-png/Atomivid';
const run = (over = {}) => ({ id: 123, head_sha: SHA, path: '.github/workflows/grok-isolated-acceptance.yml', event: 'push',
  repository: { full_name: REPO, private: false }, head_repository: { full_name: REPO },
  html_url: `https://github.com/${REPO}/actions/runs/123`, run_attempt: 1, status: 'completed', conclusion: 'success', ...over });
const response = data => new Response(JSON.stringify(data));
function reader(pages, direct) {
  const calls = [];
  return { calls, fetchImpl: async (url, init) => {
    calls.push(url); const u = new URL(url);
    assert.equal(u.origin, 'https://api.github.com'); assert.ok(u.pathname.startsWith(`/repos/${REPO}/actions/`));
    assert.equal(u.searchParams.has('head_sha'), false); assert.equal(u.searchParams.has('status'), false);
    assert.equal(init.redirect, 'error'); assert.equal(init.headers.authorization, 'Bearer fixture-reader');
    if (u.pathname.endsWith('/runs')) return response({ workflow_runs: pages[Number(u.searchParams.get('page')) - 1] ?? [] });
    return response(direct);
  } };
}
test('unfiltered workflow listing plus exact direct run identity finds the deployed source', async () => {
  const mock = reader([[run({ head_sha: 'b'.repeat(40) }), run()]], run());
  assert.equal(await locateIsolatedSource(SHA, { token: 'fixture-reader', fetchImpl: mock.fetchImpl }), '123');
  assert.equal(mock.calls.length, 2);
});
test('bounded pagination finds a source beyond the first page without using stale SHA/status indices', async () => {
  const mock = reader([Array.from({ length: 100 }, () => run({ head_sha: 'b'.repeat(40) })), [run()]], run());
  assert.equal(await locateIsolatedSource(SHA, { token: 'fixture-reader', fetchImpl: mock.fetchImpl }), '123');
  assert.equal(mock.calls.length, 3);
});
test('wrong source, repository, workflow, event and unsafe IDs never grant evidence', async () => {
  for (const patch of [{ head_sha: 'b'.repeat(40) }, { repository: { full_name: 'other/repo', private: false } },
    { path: '.github/workflows/other.yml' }, { event: 'pull_request' }, { event: 'repository_dispatch' },
    { id: -1 }, { id: Number.MAX_SAFE_INTEGER + 1 }, { head_repository: { full_name: 'other/repo' } }, { html_url: 'https://evil.test' }]) {
    const mock = reader([[run(patch)]], run());
    assert.equal(await locateIsolatedSource(SHA, { token: 'fixture-reader', fetchImpl: mock.fetchImpl }), null);
    assert.equal(mock.calls.length, 1);
  }
});
test('a newer failure or pending producer blocks an older success; no favorable-run selection', async () => {
  for (const patch of [{ status: 'in_progress', conclusion: null }, { conclusion: 'failure' }, { conclusion: 'cancelled' }]) {
    const newer = run({ id: 124, html_url: `https://github.com/${REPO}/actions/runs/124`, ...patch });
    const mock = reader([[run(), newer]], run());
    assert.equal(await locateIsolatedSource(SHA, { token: 'fixture-reader', fetchImpl: mock.fetchImpl }), null);
    assert.equal(mock.calls.length, 1);
  }
});
test('direct verification rejects changed SHA, attempt, event or status', async () => {
  for (const patch of [{ head_sha: 'b'.repeat(40) }, { run_attempt: 2 }, { event: 'workflow_dispatch' }, { conclusion: 'failure' }]) {
    const mock = reader([[run()]], run(patch));
    assert.equal(await locateIsolatedSource(SHA, { token: 'fixture-reader', fetchImpl: mock.fetchImpl }), null);
  }
});
test('missing metadata and transport errors fail closed; invalid inputs make no request', async () => {
  let calls = 0; const bad = async () => { calls++; return new Response('{}', { status: 403 }); };
  await assert.rejects(locateIsolatedSource(SHA, { token: 'fixture-reader', fetchImpl: bad }), /METADATA_UNAVAILABLE/);
  assert.equal(calls, 1);
  await assert.rejects(locateIsolatedSource('x', { token: 'fixture-reader', fetchImpl: bad }), /INPUT_INVALID/);
  await assert.rejects(locateIsolatedSource(SHA, { token: '', fetchImpl: bad }), /INPUT_INVALID/);
  assert.equal(calls, 1);
});


test('bounded readiness wait finds the exact latest producer after it completes, never an older success', async () => {
  const { waitForIsolatedSource } = await import('./isolated-source.mjs');
  assert.equal(typeof waitForIsolatedSource, 'function');
  let lists = 0, direct = 0; const pauses = [];
  const latest = run({ id: 124, html_url: `https://github.com/${REPO}/actions/runs/124` });
  const fetchImpl = async url => {
    if (new URL(url).pathname.endsWith('/runs/124')) { direct++; return response(latest); }
    assert.equal(new URL(url).pathname, `/repos/${REPO}/actions/workflows/grok-isolated-acceptance.yml/runs`);
    lists++;
    return response({ workflow_runs: [run(), lists === 1 ? { ...latest, status: 'in_progress', conclusion: null } : latest] });
  };
  assert.equal(await waitForIsolatedSource(SHA, { token: 'fixture-reader', fetchImpl, pause: async ms => pauses.push(ms) }), '124');
  assert.deepEqual(pauses, [10_000]); assert.equal(lists, 2); assert.equal(direct, 1);
});

test('bounded readiness wait exhausts three lookups without favoring old success, failed or missing evidence', async () => {
  const { waitForIsolatedSource } = await import('./isolated-source.mjs');
  assert.equal(typeof waitForIsolatedSource, 'function');
  for (const patch of [null, { status: 'in_progress', conclusion: null }, { conclusion: 'failure' }, { conclusion: 'cancelled' }]) {
    let lists = 0; const pauses = [];
    const fetchImpl = async url => {
      assert.equal(new URL(url).pathname, `/repos/${REPO}/actions/workflows/grok-isolated-acceptance.yml/runs`);
      lists++;
      return response({ workflow_runs: patch ? [run(), run({ id: 124, html_url: `https://github.com/${REPO}/actions/runs/124`, ...patch })] : [] });
    };
    assert.equal(await waitForIsolatedSource(SHA, { token: 'fixture-reader', fetchImpl, pause: async ms => pauses.push(ms) }), null);
    assert.equal(lists, 3); assert.deepEqual(pauses, [10_000, 10_000]);
  }
});

test('readiness wait propagates metadata and input errors immediately instead of retrying them', async () => {
  const { waitForIsolatedSource } = await import('./isolated-source.mjs');
  assert.equal(typeof waitForIsolatedSource, 'function');
  let calls = 0; const pauses = [];
  const options = { token: 'fixture-reader', fetchImpl: async () => { calls++; return new Response('{}', { status: 403 }); }, pause: async ms => pauses.push(ms) };
  await assert.rejects(waitForIsolatedSource(SHA, options), /METADATA_UNAVAILABLE/);
  assert.equal(calls, 1); assert.deepEqual(pauses, []);
  await assert.rejects(waitForIsolatedSource('bad-sha', options), /INPUT_INVALID/);
  assert.equal(calls, 1); assert.deepEqual(pauses, []);
});


test('the actual CLI waits for exact-source readiness using metadata doubles and no real network', () => {
  const preload = String.raw`
    const repo = 'hanzmo16-png/Atomivid', sha = 'a'.repeat(40);
    const ready = { id:124, head_sha:sha, path:'.github/workflows/grok-isolated-acceptance.yml', event:'push',
      repository:{full_name:repo,private:false}, head_repository:{full_name:repo},
      html_url:'https://github.com/'+repo+'/actions/runs/124', run_attempt:1, status:'completed', conclusion:'success' };
    let lists=0,direct=0;const pauses=[];
    globalThis.fetch=async (url,init)=>{
      const u=new URL(url);
      if(u.origin!=='https://api.github.com'||init.headers.authorization!=='Bearer fixture-reader')throw Error('UNEXPECTED_FIXTURE_REQUEST');
      if(u.pathname==='/repos/'+repo+'/actions/workflows/grok-isolated-acceptance.yml/runs'){
        lists++;return Response.json({workflow_runs:[lists===1?{...ready,status:'in_progress',conclusion:null}:ready]});
      }
      if(u.pathname==='/repos/'+repo+'/actions/runs/124'){direct++;return Response.json(ready);}
      throw Error('UNEXPECTED_FIXTURE_PATH');
    };
    const timer=globalThis.setTimeout;
    globalThis.setTimeout=(fn,ms,...args)=>{if(ms!==10000)return timer(fn,ms,...args);pauses.push(ms);queueMicrotask(()=>fn(...args));return 0;};
    process.once('beforeExit',()=>process.stderr.write('FIXTURE_STATE '+JSON.stringify({lists,direct,pauses})+'\n'));
  `;
  const result = spawnSync(process.execPath, ['--import', `data:text/javascript;base64,${Buffer.from(preload).toString('base64')}`,
    fileURLToPath(new URL('./isolated-source.mjs', import.meta.url)), SHA], {
    env: { GH_TOKEN: 'fixture-reader' }, timeout: 5000, encoding: 'utf8',
  });
  assert.equal(result.error, undefined); assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '124\n');
  const receipt = result.stderr.match(/^FIXTURE_STATE (.+)$/m); assert.ok(receipt);
  assert.deepEqual(JSON.parse(receipt[1]), { lists: 2, direct: 1, pauses: [10_000] });
});
