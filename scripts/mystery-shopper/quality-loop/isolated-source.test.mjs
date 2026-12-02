import test from 'node:test';
import assert from 'node:assert/strict';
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
