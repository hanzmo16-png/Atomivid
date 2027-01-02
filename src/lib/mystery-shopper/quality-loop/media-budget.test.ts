import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mediaTransferAdmission, plannedMonthlyBytes, MONTHLY_AUTHORIZED_BYTES, mediaSlotEligible, priorOperatorCyclesToday } from './media-budget';

const snap = JSON.parse(readFileSync('docs/budget/supabase-usage-snapshot.json', 'utf8'));
const at = (iso: string) => new Date(iso);
const cron = (slot: string) => ({ trigger: 'schedule', cycleId: `cron-${slot}`, priorOperatorCyclesToday: 0 });
const manual = (prior: number) => ({ trigger: 'workflow_dispatch', cycleId: 'manual-123', priorOperatorCyclesToday: prior });
const NOW = at('2026-11-29T15:40:00Z');

test('worst-case plan stays far inside the authorized 2 GB/month and 1 % of free egress', () => {
  assert.ok(plannedMonthlyBytes() < MONTHLY_AUTHORIZED_BYTES / 2);
  assert.equal(plannedMonthlyBytes(), 8 * 31 * 4 * 262_144); // ≈ 0.24 GiB
});

test('automatic eligibility comes from the dispatched slot, not the wall clock', () => {
  // 12:00 slot admitted even if the media stage runs at 12:31; 11:30 slot denied even if it runs at 12:01.
  assert.equal(mediaTransferAdmission(snap, cron('2026-11-29T12:00:00.000Z'), at('2026-11-29T12:31:00Z')).allowed, true);
  assert.equal(mediaTransferAdmission(snap, cron('2026-11-29T11:30:00.000Z'), at('2026-11-29T12:01:00Z')).allowed, false);
  for (const h of ['00', '06', '18']) assert.equal(mediaSlotEligible(cron(`2026-11-30T${h}:00:00.000Z`)), true);
  for (const s of ['12:30', '13:00', '05:00']) assert.equal(mediaSlotEligible(cron(`2026-11-30T${s}:00.000Z`)), false);
  assert.equal(mediaSlotEligible({ trigger: 'schedule', cycleId: 'schedule-99', priorOperatorCyclesToday: 0 }), false);
  assert.equal(mediaSlotEligible({ trigger: 'deployment_status', cycleId: 'deployment-1-abc', priorOperatorCyclesToday: 0 }), false);
});

test('operator runs consume a persisted daily allowance of 4', () => {
  assert.equal(mediaTransferAdmission(snap, manual(0), NOW).allowed, true);
  assert.equal(mediaTransferAdmission(snap, manual(3), NOW).allowed, true);
  assert.equal(mediaTransferAdmission(snap, manual(4), NOW).reason, 'NOT_A_MEDIA_SLOT_OR_ALLOWANCE_USED');
  const cycles = [{ id: 'manual-1', startedAt: '2026-11-29T01:00:00Z' }, { id: 'manual-2', startedAt: '2026-11-28T23:00:00Z' }, { id: 'cron-x', startedAt: '2026-11-29T02:00:00Z' }];
  assert.equal(priorOperatorCyclesToday(cycles, NOW), 1);
  assert.equal(priorOperatorCyclesToday(undefined, NOW), 4, 'unknown history counts as exhausted');
});

test('denies missing/foreign/out-of-cycle snapshots and thin headroom', () => {
  assert.equal(mediaTransferAdmission(null, manual(0), NOW).reason, 'USAGE_SNAPSHOT_MISSING');
  assert.equal(mediaTransferAdmission(snap, manual(0), at('2026-12-27T00:00:00Z')).reason, 'USAGE_SNAPSHOT_OUT_OF_CYCLE');
  assert.equal(mediaTransferAdmission({ ...snap, capturedAt: '2026-12-28T00:00:00Z' }, manual(0), NOW).reason, 'USAGE_SNAPSHOT_INVALID');
  assert.equal(mediaTransferAdmission({ ...snap, egress: { usedGb: 200, quotaGb: 250 } }, manual(0), NOW).reason, 'EGRESS_HEADROOM_INSUFFICIENT');
  assert.equal(mediaTransferAdmission({ ...snap, cachedEgress: { usedGb: 'x', quotaGb: 250 } }, manual(0), NOW).reason, 'EGRESS_HEADROOM_INSUFFICIENT');
});

test('delayed 6h tick (:30) is admitted once per window when :00 did not run, preserving 4/day cap', async () => {
  const { delayedMediaSlotEligible } = await import('./media-budget');
  const delayed0630 = cron('2027-01-02T06:30:00.000Z');
  assert.equal(delayedMediaSlotEligible(delayed0630, []), true);
  assert.equal(
    delayedMediaSlotEligible(delayed0630, [{ id: 'cron-2027-01-02T06:00:00.000Z', trigger: 'schedule' }]),
    false,
  );
  assert.equal(delayedMediaSlotEligible(cron('2027-01-02T14:00:00.000Z'), []), false);
  assert.equal(delayedMediaSlotEligible(cron('2027-01-02T23:30:00.000Z'), []), false);
});

