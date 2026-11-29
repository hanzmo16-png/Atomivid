import test from 'node:test';
import assert from 'node:assert/strict';
import { allowMediaProbe, targetOrigin } from './policy';

for (const trigger of ['workflow_dispatch', 'schedule', 'deployment_status', 'repository_dispatch', 'unknown']) {
  test(`${trigger} is not evidence of free media transfer`, () => {
    assert.equal(allowMediaProbe(trigger, false), false);
    assert.equal(allowMediaProbe(trigger, true), false, 'a local-fixture flag cannot turn a remote trigger into transfer authority');
  });
}

test('only an explicitly identified local fixture can probe synthetic media', () => {
  assert.equal(allowMediaProbe('fixture', true), true);
  assert.equal(allowMediaProbe('fixture', false), false);
  assert.equal(targetOrigin('http://127.0.0.1:3100', true), 'http://127.0.0.1:3100');
  for (const origin of ['https://atomivid.vercel.app', 'https://atomicvid.app']) {
    assert.throws(() => targetOrigin(origin, true), /FIXTURE_MUST_BE_LOCAL/);
  }
});

test('remote probes need an explicit admitted transfer budget, never the fixture flag', () => {
  assert.equal(allowMediaProbe('workflow_dispatch', false, { allowed: true }), true);
  assert.equal(allowMediaProbe('schedule', false, { allowed: true }), true);
  assert.equal(allowMediaProbe('schedule', true, { allowed: true }), false, 'fixture runs never read production media');
  assert.equal(allowMediaProbe('schedule', false, { allowed: 'true' }), false);
  assert.equal(allowMediaProbe('schedule', false, null), false);
  assert.equal(allowMediaProbe('fixture', true, { allowed: false }), true);
});
