import test from 'node:test';
import assert from 'node:assert/strict';
import { certificationReport, certificationMarkdown, clientCertificationReport } from './certification';
import { initialQueue, publicView, PRODUCTS, type Cycle, type Check } from './model';

const SHA = 'a'.repeat(40), AT = '2026-11-30T13:00:00.000Z';
const check = (id: string, product: Check['product'], state: Check['state'] = 'PASS', detail = ''): Check => ({ id, product, state, detail, severity: 'P1', owner: 'codex', module: 'test' });
function cycle(): Cycle {
  return { id: 'manual-proof', trigger: 'workflow_dispatch', scope: 'authenticated-readonly', authenticated: true,
    sha: SHA, runnerSha: SHA, startedAt: AT, finishedAt: AT, url: 'https://github.com/example/run', sentinel: 'READ', spendUsd: 0,
    checks: [ ...['qa-auth', 'deployed-sha', 'deployment-sha-stability'].map(id => check(id, 'account-nav')),
      ...PRODUCTS.flatMap(product => [
        ...[412, 1440].flatMap(w => [check(`route-${product}-${w}`, product), check(`layout-${product}-${w}`, product)]),
        ...['download-sample', 'playback-sample', 'full-file-integrity'].map(id => check(id, product)),
        check('provider-readiness', product, 'BLOCKED', 'Resource evidence unverified: BALANCE_STALE, CROSS_PRODUCT_LEDGER_UNVERIFIED; no provider calls made'),
      ]) ],
  };
}

test('financial observations cannot invalidate proven UI/media; raw checks and admission remain unchanged', () => {
  const c = cycle(), before = structuredClone(c);
  const report = certificationReport(c, AT);
  assert.ok(report.every(r => r.observedFunctionality.state === 'PASS'));
  assert.ok(report.every(r => r.financialAudit.state === 'PENDING'));
  assert.ok(report.every(r => r.newGeneration.state === 'NOT_EVALUATED'));
  assert.deepEqual(report[0].financialAudit.observations, ['BALANCE_STALE', 'CROSS_PRODUCT_LEDGER_UNVERIFIED']);
  assert.deepEqual(c, before);
  const q = initialQueue(AT); q.cycles.push(c);
  assert.equal(publicView(q, AT).operational, 'BLOCKED', 'the aggregate runner state still describes all controls');
  assert.match(certificationMarkdown(c, AT), /No evaluada en este ciclo/);
});

test('media failure, missing control and blocked navigation remain functional failures/pending', () => {
  for (const state of ['FAIL', 'BLOCKED', 'SKIP'] as const) {
    const c = cycle(); c.checks.find(v => v.product === 'reels' && v.id === 'full-file-integrity')!.state = state;
    assert.equal(certificationReport(c, AT)[1].observedFunctionality.state, state === 'FAIL' ? 'FAIL' : 'PENDING');
  }
  const c = cycle(); c.checks = c.checks.filter(v => v.id !== 'route-reels-1440');
  assert.equal(certificationReport(c, AT)[1].observedFunctionality.state, 'PENDING');
});

test('fixtures, mixed SHA, stale/future clocks and missing authentication cannot certify production observations', () => {
  for (const patch of [{ scope: 'fixture' }, { trigger: 'fixture' }, { sha: 'b'.repeat(40) }, { authenticated: false }, { finishedAt: '2026-11-29T13:00:00Z' }, { finishedAt: '2026-11-30T14:00:00Z' }] as Partial<Cycle>[]) {
    assert.ok(certificationReport({ ...cycle(), ...patch }, AT).every(r => r.observedFunctionality.state === 'PENDING'));
  }
  assert.ok(certificationReport(null, AT).every(r => r.observedFunctionality.state === 'PENDING'));
  const c = cycle(); c.checks.find(v => v.id === 'deployment-sha-stability')!.state = 'BLOCKED';
  assert.ok(certificationReport(c, AT).every(r => r.observedFunctionality.state === 'PENDING'));
});

test('worker problems and mixed diagnostics remain visible, not mislabeled as financial', () => {
  const c = cycle(); const p = c.checks.find(v => v.product === 'youtube' && v.id === 'provider-readiness')!;
  p.detail = 'Resource evidence unverified: BALANCE_STALE, WORKER_COVERAGE_UNVERIFIED, OBSERVATION_MISSING, ADMISSION_UNVERIFIED_OR_REFUSED; no provider calls made';
  const r = certificationReport(c, AT)[0];
  assert.deepEqual(r.financialAudit.observations, ['BALANCE_STALE']);
  assert.deepEqual(r.providerObservation.technical, ['WORKER_COVERAGE_UNVERIFIED']);
  assert.deepEqual(r.providerObservation.unresolved, ['OBSERVATION_MISSING', 'ADMISSION_UNVERIFIED_OR_REFUSED']);
  assert.equal(r.providerObservation.state, 'UNVERIFIED');
  p.detail = 'Resource evidence unverified: NEW_UNKNOWN_REASON; no provider calls made';
  assert.deepEqual(certificationReport(c, AT)[0].providerObservation.unresolved, ['RESOURCE_OR_CROSS_PRODUCT_COVERAGE_UNVERIFIED']);
});

test('green readiness is neither a completed financial audit nor a real generation', () => {
  const c = cycle(); c.checks.filter(v => v.id === 'provider-readiness').forEach(v => { v.state = 'PASS'; v.detail = 'Readiness observed only; paid tests remain prohibited'; });
  const r = certificationReport(c, AT)[0];
  assert.equal(r.providerObservation.state, 'OBSERVED_READY');
  assert.equal(r.providerObservation.scope, 'OBSERVED_PROVIDER_ONLY');
  assert.equal(r.providerObservation.executionAdmitted, false);
  assert.equal(r.providerObservation.balanceSufficiencyVerified, false);
  assert.equal(r.financialAudit.state, 'PENDING');
  assert.equal(r.newGeneration.state, 'NOT_EVALUATED');

  const la = cycle(); la.checks.filter(v => v.id === 'provider-readiness').forEach(v => { v.state = 'PASS'; v.detail = 'Level A READY (read-only infrastructure, SHA verified, fresh); Level B NOT_APPLICABLE (NO_ACTIVE_SELECTED_PLAN); paid tests remain prohibited'; });
  const lr = certificationReport(la, AT)[0];
  assert.equal(lr.providerObservation.scope, 'LEVEL_A_READ_ONLY_INFRASTRUCTURE');
  assert.equal(lr.providerObservation.executionAdmitted, false);
  assert.equal(lr.providerObservation.balanceSufficiencyVerified, false);
});


test('client clock can expire evidence but never upgrade a server refusal', () => {
  const c = cycle(), fresh = certificationReport(c, AT);
  const late = new Date(Date.parse(AT) + 76 * 60_000).toISOString();
  const serverExpired = certificationReport(c, late);
  assert.ok(clientCertificationReport(c, AT, serverExpired).every(r => r.observedFunctionality.state === 'PENDING'));
  assert.ok(clientCertificationReport(c, AT, undefined).every(r => r.observedFunctionality.state === 'PENDING'));
  assert.ok(clientCertificationReport(c, late, fresh).every(r => r.observedFunctionality.state === 'PENDING'));
  assert.ok(clientCertificationReport(null, AT, fresh).every(r => r.observedFunctionality.state === 'PENDING'));
  assert.ok(clientCertificationReport(c, AT, fresh).every(r => r.observedFunctionality.state === 'PASS'));
});

test('unavailable selected plan is technical uncertainty, never an invented wallet failure', () => {
  const c = cycle();
  for (const p of c.checks.filter(v => v.id === 'provider-readiness'))
    p.detail = 'Resource evidence unverified: PRODUCTION_PLAN_UNVERIFIED; no provider calls made';
  const before = structuredClone(c), rows = certificationReport(c, AT);
  assert.ok(rows.every(r => r.observedFunctionality.state === 'PASS'));
  assert.ok(rows.every(r => r.providerObservation.state === 'UNVERIFIED'));
  assert.ok(rows.every(r => r.providerObservation.technical.includes('PRODUCTION_PLAN_UNVERIFIED')));
  assert.ok(rows.every(r => r.financialAudit.observations.length === 0));
  assert.ok(rows.every(r => r.financialAudit.state === 'PENDING'));
  assert.deepEqual(c, before);
});

test('recorded envelope without full execution coverage is technical uncertainty, never financial-only', () => {
 const c = cycle();
 for (const p of c.checks.filter(c => c.id === 'provider-readiness')) p.detail = 'Resource evidence unverified: EXECUTION_DEPENDENCIES_UNVERIFIED; no provider calls made';
 const rows = certificationReport(c, AT);
 assert.ok(rows.every(r => r.providerObservation.technical.includes('EXECUTION_DEPENDENCIES_UNVERIFIED')));
 assert.ok(rows.every(r => r.financialAudit.state === 'PENDING'));
});
