import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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
      deployment: { environment }, deployment_status: { state: 'success' },
    } },
    inputs: { operation }, needs: { 'quality-loop': { result } },
    always: () => true, format: (template, value) => template.replace('{0}', value),
  }, { timeout: 100 }));
}

function stepSelected(step, operation) {
  if (!step.if) return true;
  return Boolean(runInNewContext(`(${step.if})`, {
    inputs: { operation }, always: () => true,
  }, { timeout: 100 }));
}

test('the existing workflow exposes explicit mirror-only dispatch', () => {
  assert.ok(workflow.on.workflow_dispatch.inputs.operation.options.includes('quality-loop-mirror'));
  assert.equal(workflow.jobs['quality-loop-drive'].environment, 'orchestrator');
  assert.deepEqual(workflow.jobs['quality-loop-drive'].permissions, { contents: 'write', 'id-token': 'write' });
});

test('every QA credential consumer shares one session exclusion group while Drive mirror stays independent', () => {
  const consumers = Object.entries(workflow.jobs)
    .filter(([, job]) => /MYSTERY_SHOPPER_QA_(?:EMAIL|PASSWORD)/.test(JSON.stringify(job)))
    .map(([name]) => name).sort();
  const expected = ['evaluar', 'qa-preflight', 'quality-loop'];
  assert.deepEqual(consumers, expected, 'only the three existing jobs consume this QA identity');
  assert.equal(new Set(consumers.map(name => workflow.jobs[name].concurrency?.group)).size, 1,
    'jobs sharing QA credentials must not use disjoint concurrency groups');
  for (const name of consumers) {
    assert.equal(workflow.jobs[name].concurrency?.group, 'mystery-shopper-qa-session');
    assert.equal(workflow.jobs[name].concurrency?.queue, 'max',
      'the shared lock must retain pending work rather than use the default replaceable single slot');
    assert.equal(workflow.jobs[name].concurrency?.['cancel-in-progress'], false,
      'never cancel an in-flight authenticated or potentially paid campaign');
  }
  assert.deepEqual(Object.entries(workflow.jobs)
    .filter(([, job]) => job.concurrency?.group === 'mystery-shopper-qa-session')
    .map(([name]) => name).sort(), expected, 'no unrelated job shares the QA lock');
  const mirror = workflow.jobs['quality-loop-drive'];
  assert.equal(typeof mirror.concurrency?.group, 'string');
  assert.notEqual(mirror.concurrency.group, 'mystery-shopper-qa-session');
  assert.equal(mirror.concurrency['cancel-in-progress'], false);
});

test('queue-only probe selects one existing job and only a bounded public-metadata sleep step', () => {
  assert.ok(workflow.on.workflow_dispatch.inputs.operation.options.includes('qa-queue-probe'));
  for (const ref of [`refs/heads/${defaultBranch}`, 'refs/heads/codex/proposed-queue-probe']) {
    const jobs = Object.keys(workflow.jobs)
      .filter(job => selected(job, 'workflow_dispatch', 'qa-queue-probe', ref));
    assert.deepEqual(jobs, ['qa-preflight'], 'no evaluator, inspector, Drive mirror or fixture job may run');
  }
  assert.equal(workflow.env, undefined, 'the probe must not inherit workflow-level credentials');
  assert.equal(workflow.jobs['qa-preflight'].env, undefined, 'the probe must not inherit job-level credentials');
  const steps = workflow.jobs['qa-preflight'].steps;
  const enabled = steps.filter(step => stepSelected(step, 'qa-queue-probe'));
  assert.equal(enabled.length, 1, 'checkout, setup, install, auth, observe and artifact steps must all skip');
  const probe = enabled[0];
  assert.equal(probe.id, 'qa_queue_probe');
  assert.equal(probe.uses, undefined); assert.equal(probe.env, undefined); assert.equal(probe.with, undefined);
  assert.doesNotMatch(JSON.stringify(probe), /secrets\.|MYSTERY_SHOPPER_QA_|SUPABASE|VERCEL|https?:\/\//);
  assert.deepEqual(probe.run.trim().split('\n'), [
    'printf \'QA_QUEUE_PROBE start run=%s at=%s\\n\' "$GITHUB_RUN_ID" "$(date -u +%Y-%m-%dT%H:%M:%SZ)"',
    'sleep 20',
    'printf \'QA_QUEUE_PROBE end run=%s at=%s\\n\' "$GITHUB_RUN_ID" "$(date -u +%Y-%m-%dT%H:%M:%SZ)"',
  ], 'the only commands are safe public run-id/timestamps and a bounded sleep');
  for (const operation of ['qa-preflight', 'observe-reel']) {
    const normal = steps.filter(step => stepSelected(step, operation));
    assert.equal(normal.length, steps.length - 1, 'all existing normal-mode steps retain selection');
    assert.ok(normal.every(step => step.id !== 'qa_queue_probe'));
  }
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
  assert.equal(selected('quality-loop-drive', 'schedule', '', ref), false);
});
