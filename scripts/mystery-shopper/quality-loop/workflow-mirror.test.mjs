import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, existsSync, appendFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';

const { load } = createRequire(import.meta.url)('js-yaml');
const workflow = load(readFileSync('.github/workflows/mystery-shopper.yml', 'utf8'));
const defaultBranch = 'claude/atomivid-mvp-setup-0079jv';
const sha = 'aea35c69e06062df25228ebf1576e8e703091f8c';

// Evaluate the actual YAML selectors, not a second implementation of the routing.
// The context has no process, credentials, provider clients or network interfaces.
function selected(job, event, operation, ref, result = 'skipped', environment = 'Production') {
  const expression = workflow.jobs[job].if.replaceAll('needs.quality-loop', 'needs["quality-loop"]');
  return Boolean(runInNewContext(`(${expression})`, {
    github: { event_name: event, ref, ref_name: ref.replace(/^refs\/heads\//, ''), event: {
      repository: { private: false, default_branch: defaultBranch },
      action: event === 'repository_dispatch' ? (operation || 'aql-tick') : undefined,
      client_payload: { slot: '2026-11-29T03:00:00.000Z', source: 'vercel-cron' },
      deployment: { environment }, deployment_status: { state: 'success' },
    } },
    inputs: { operation }, needs: { 'quality-loop': { result } },
    always: () => true, format: (template, value) => template.replace('{0}', value),
  }, { timeout: 100 }));
}

test('the existing workflow exposes explicit mirror-only dispatch', () => {
  assert.ok(workflow.on.workflow_dispatch.inputs.operation.options.includes('quality-loop-mirror'));
  assert.equal(workflow.jobs['quality-loop-drive'].environment, 'orchestrator');
  assert.deepEqual(workflow.jobs['quality-loop-drive'].permissions, { contents: 'write', 'id-token': 'write' });
});

test('QA credential consumers share the documented max queue while Drive remains independent', () => {
  const consumers = Object.entries(workflow.jobs)
    .filter(([, job]) => /MYSTERY_SHOPPER_QA_(?:EMAIL|PASSWORD)/.test(JSON.stringify(job)))
    .map(([name]) => name).sort();
  const expected = ['evaluar', 'qa-preflight', 'quality-loop'];
  assert.deepEqual(consumers, expected);
  // GitHub queue:max retains up to 100 pending; this checks configuration, not a simulated queue.
  for (const name of consumers) assert.deepEqual(workflow.jobs[name].concurrency, {
    group: 'mystery-shopper-qa-session', queue: 'max', 'cancel-in-progress': false,
  });
  assert.deepEqual(Object.entries(workflow.jobs)
    .filter(([, job]) => job.concurrency?.group === 'mystery-shopper-qa-session')
    .map(([name]) => name).sort(), expected);
  assert.deepEqual(workflow.jobs['quality-loop-drive'].concurrency, {
    group: 'quality-loop-drive-mirror', 'cancel-in-progress': false,
  });
  assert.ok(!workflow.on.workflow_dispatch.inputs.operation.options.includes('qa-queue-probe'));
});

test('mirror-only default-branch dispatch selects only Drive, never browser, evaluator, QA or tests', () => {
  const jobs = Object.keys(workflow.jobs).filter(job => selected(job, 'workflow_dispatch', 'quality-loop-mirror', `refs/heads/${defaultBranch}`));
  assert.deepEqual(jobs, ['quality-loop-drive']);
});

for (const ref of ['refs/heads/feature/untrusted', `refs/heads/${sha}`, 'refs/tags/release', defaultBranch, '']) {
  test(`mirror-only refuses non-default trusted context: ${ref || '(missing)'}`, () => {
    assert.equal(selected('quality-loop-drive', 'workflow_dispatch', 'quality-loop-mirror', ref), false);
    assert.equal(selected('evaluar', 'workflow_dispatch', 'quality-loop-mirror', ref), false);
  });
}

for (const result of ['success', 'failure']) {
  test(`a genuine default-branch schedule still mirrors after ${result}`, () => {
    assert.equal(selected('quality-loop', 'schedule', '', `refs/heads/${defaultBranch}`), true);
    assert.equal(selected('quality-loop-drive', 'schedule', '', `refs/heads/${defaultBranch}`, result), true);
  });
}

test('retired aql-tick starts no jobs; panel dispatch remains distinct; native schedule is registered', () => {
  const ref = `refs/heads/${defaultBranch}`;
  assert.equal(selected('evaluar', 'repository_dispatch', 'aql-tick', ref), false);
  assert.equal(selected('quality-loop', 'repository_dispatch', 'mystery-shopper-run', ref), false);
  assert.equal(selected('evaluar', 'repository_dispatch', 'mystery-shopper-run', ref), true);
  assert.equal(selected('quality-loop', 'schedule', '', ref), true);
  assert.deepEqual(workflow.on.schedule, [{ cron: '23,53 * * * *' }]);
  for (const job of Object.keys(workflow.jobs)) assert.equal(selected(job, 'repository_dispatch', 'aql-tick', ref), false);
});


test('detached Production deployment retains its branch fence and cannot gain Drive credentials', () => {
  assert.equal(selected('quality-loop', 'deployment_status', '', `refs/heads/${sha}`), true);
  assert.equal(selected('quality-loop-drive', 'deployment_status', '', `refs/heads/${sha}`, 'failure'), false);
  assert.equal(selected('quality-loop', 'deployment_status', '', `refs/heads/${sha}`, 'skipped', 'Preview'), false);
});

test('normal manual inspection and paid campaign selectors retain their distinct contracts', () => {
  const ref = `refs/heads/${defaultBranch}`;
  assert.equal(selected('quality-loop', 'workflow_dispatch', 'quality-loop', ref), true);
  assert.equal(selected('evaluar', 'workflow_dispatch', 'quality-loop', ref), false);
  assert.equal(selected('evaluar', 'workflow_dispatch', 'campaign-real', ref), true);
  assert.equal(selected('quality-loop-drive', 'workflow_dispatch', 'campaign-real', ref), false);
  assert.equal(selected('quality-loop-drive', 'schedule', '', ref, 'success'), true);
});

test('native authenticated inspection never uploads its output directory as an Actions artifact', () => {
  assert.ok(!workflow.jobs['quality-loop'].steps.some(step => /^actions\/upload-artifact@/.test(step.uses || '')));
  assert.ok(workflow.jobs.pruebas.steps.some(step => /^actions\/upload-artifact@/.test(step.uses || '')), 'isolated fixture artifacts remain available');
});

test('runner emits its current cycle without serializing the complete persistent queue', async () => {
  const require = createRequire(import.meta.url);
  const ts = require('typescript');
  const source = readFileSync('scripts/mystery-shopper/quality-loop/run.ts', 'utf8');
  const writes = [];
  const privateMarker = 'PRIVATE_PRIOR_QUEUE_HISTORY_NOT_FOR_ARTIFACTS';
  const state = { enabled: true, cycles: [{ detail: privateMarker }], lastAlert: null };
  const cycle = { id: 'manual-1', trigger: 'workflow_dispatch', authenticated: true, sha, checks: [{ state: 'PASS' }], spendUsd: 0 };
  const provenance = { proof: 'GITHUB_ACTIONS_API', event: 'workflow_dispatch', repository: 'hanzmo16-png/Atomivid', workflowPath: '.github/workflows/mystery-shopper.yml', runId: '1', runAttempt: 1, createdAt: '2026-12-02T00:00:00.000Z', sha };
  const env = { AQL_TRIGGER: 'workflow_dispatch', GITHUB_TOKEN: 'synthetic-only', GITHUB_SHA: sha, GITHUB_RUN_ID: '1', MYSTERY_SHOPPER_AUTO: '1', AQL_PUBLIC_REPO: 'true', RUNNER_OS: 'Linux', MS_OUT_DIR: '/synthetic-output', GITHUB_STEP_SUMMARY: '/synthetic-step-summary' };
  const model = { claimCycle: () => 'fixture-lease', finishCycle: () => {}, event: () => {}, publicView: value => value, PRODUCTS: [] };
  // Execute the real pure projection: this privacy test must cover every emitted field.
  const certification = { exports: {} };
  runInNewContext(ts.transpileModule(readFileSync('src/lib/mystery-shopper/quality-loop/certification.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, certification);
  const modules = {
    'node:crypto': require('node:crypto'), 'node:path': require('node:path'),
    'node:fs/promises': { mkdir: async () => {}, readFile: async () => '{}', writeFile: async (file, body) => { writes.push({ file, body }); } },
    '../../../src/lib/mystery-shopper/quality-loop/github-store': { GitHubQueueStore: class { async read() { return { state }; } }, update: async (_store, change) => change(state) },
    '../../../src/lib/mystery-shopper/quality-loop/model': model,
    '../../../src/lib/mystery-shopper/quality-loop/certification': certification.exports,
    '../../../src/lib/mystery-shopper/quality-loop/replay-outcome': { completedReplayOutcome: () => { throw new Error('unexpected replay'); } },
    '../../../src/lib/mystery-shopper/quality-loop/media-budget': { priorOperatorCyclesToday: () => 0 },
    '../../../src/lib/mystery-shopper/quality-loop/full-media-budget': { reserveFullTransfer: () => assert.fail('unexpected payload admission in privacy fixture'), certificateFor: () => null, rememberCertificate: () => assert.fail('unexpected certificate write in privacy fixture') },
    '../../../src/lib/mystery-shopper/quality-loop/native-scheduler': { readRunIdentity: async () => ({ id: cycle.id, trigger: cycle.trigger, provenance }), replayIdentity: () => cycle.id, assertAutomaticDailyCap: () => assert.fail('manual fixture must not use automatic allowance') },
    './browser': { observe: async () => cycle },
  };
  const compiled = ts.transpileModule(source.replace('main().catch', 'globalThis.runnerDone=main().catch'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  const context = { exports: {}, process: { env }, console: { log() {}, error(message) { throw new Error(message); } }, require: name => { assert.ok(name in modules, `unexpected dependency: ${name}`); return modules[name]; } };
  runInNewContext(compiled, context, { timeout: 1000 });
  await context.runnerDone;
  assert.deepEqual(writes.map(write => write.file).sort(), ['/synthetic-output/certification.json', '/synthetic-output/cycle.json', '/synthetic-output/identity.json', '/synthetic-step-summary', '/synthetic-step-summary']);
  assert.ok(writes.every(write => !write.body.includes(privateMarker)), 'prior queue history must never be emitted');
  assert.deepEqual(JSON.parse(writes.find(write => write.file.endsWith('/cycle.json')).body), cycle);
  const report = JSON.parse(writes.find(write => write.file.endsWith('/certification.json')).body);
  assert.equal(report.cycleId, cycle.id);
  assert.equal(report.products.length, 4);
  assert.ok(report.products.every(row => row.newGeneration.state === 'NOT_EVALUATED'));
  assert.equal(context.process.exitCode, undefined);
});


test('isolated browser evidence directory is created before any regression runs', () => {
  const step = workflow.jobs.pruebas.steps.find(value => value.name === 'Quality loop regression and controlled browser cycle (isolated fixtures)');
  assert.ok(step);
  const bootstrap = step.run.trim().split('\n')[0].trim();
  assert.equal(bootstrap, 'mkdir -p "$AQL_EVIDENCE_DIR"');
  const root = mkdtempSync(join(tmpdir(), 'aql-evidence-bootstrap-'));
  const directory = join(root, 'previously-absent', 'quality-loop-fixtures');
  try {
    assert.equal(existsSync(directory), false);
    execFileSync('bash', ['-eu', '-c', bootstrap], { env: { PATH: process.env.PATH, AQL_EVIDENCE_DIR: directory } });
    const evidence = join(directory, 'h264-playback.jsonl');
    appendFileSync(evidence, JSON.stringify({ fixtureOnly: true, bootstrap: 'verified' }) + '\n');
    assert.deepEqual(JSON.parse(readFileSync(evidence, 'utf8')), { fixtureOnly: true, bootstrap: 'verified' });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('native worker prepares pinned binaries after ignore-scripts install and before any production observation', () => {
  const steps = workflow.jobs['quality-loop'].steps;
  const install = steps.findIndex(s => s.run === 'npm ci --ignore-scripts --no-audit --no-fund');
  const prepare = steps.findIndex(s => s.run === 'node scripts/mystery-shopper/quality-loop/prepare-media-tools.mjs');
  const observe = steps.findIndex(s => s.name === 'Recorrido periódico no mutante');
  assert.ok(install >= 0 && prepare > install && observe > prepare);
  assert.ok(workflow.jobs.pruebas.steps.some(s => s.run?.includes('node --test scripts/mystery-shopper/quality-loop/prepare-media-tools.test.mjs')));
});

 test('isolated source discovery verifies exact run and artifact manifest without the degraded server filters', () => {
 const step = workflow.jobs['quality-loop'].steps.find(value => /isolated-source\.mjs/.test(value.run || ''));
 assert.ok(step);
 assert.match(step.run, /isolated-evidence-\$run_id/);
 assert.match(step.run, /sha256sum --check --status SHA256SUMS/);
 assert.doesNotMatch(step.run, /gh run list|--commit|--status success/);
 });
