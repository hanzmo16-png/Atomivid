import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mediaTransferAdmission, plannedMonthlyBytes, MONTHLY_AUTHORIZED_BYTES, mediaSlotEligible } from './media-budget';

const snap = JSON.parse(readFileSync('docs/budget/supabase-usage-snapshot.json', 'utf8'));
const at = (iso: string) => new Date(iso);

test('worst-case plan stays far inside the authorized 2 GB/month and 1 % of free egress', () => {
  assert.ok(plannedMonthlyBytes() < MONTHLY_AUTHORIZED_BYTES / 2);
  assert.equal(plannedMonthlyBytes(), 8 * 31 * 4 * 262_144); // ≈ 0.24 GiB
});

test('admits operator runs and the 4 daily automatic slots inside the snapshot cycle', () => {
  assert.equal(mediaTransferAdmission(snap, 'workflow_dispatch', at('2026-11-29T15:00:00Z')).allowed, true);
  assert.equal(mediaTransferAdmission(snap, 'repository_dispatch', at('2026-11-29T12:23:50Z')).allowed, true);
  assert.equal(mediaTransferAdmission(snap, 'schedule', at('2026-11-30T18:24:00Z')).allowed, true);
});

test('denies other slots, deployments, missing/foreign/out-of-cycle snapshots and thin headroom', () => {
  assert.equal(mediaTransferAdmission(snap, 'repository_dispatch', at('2026-11-29T12:53:50Z')).reason, 'NOT_A_MEDIA_SLOT');
  assert.equal(mediaTransferAdmission(snap, 'repository_dispatch', at('2026-11-29T13:23:50Z')).reason, 'NOT_A_MEDIA_SLOT');
  assert.equal(mediaTransferAdmission(snap, 'deployment_status', at('2026-11-29T12:10:00Z')).reason, 'NOT_A_MEDIA_SLOT');
  assert.equal(mediaTransferAdmission(null, 'workflow_dispatch', at('2026-11-29T15:00:00Z')).reason, 'USAGE_SNAPSHOT_MISSING');
  assert.equal(mediaTransferAdmission(snap, 'workflow_dispatch', at('2026-12-27T00:00:00Z')).reason, 'USAGE_SNAPSHOT_OUT_OF_CYCLE');
  assert.equal(mediaTransferAdmission({ ...snap, capturedAt: '2026-12-28T00:00:00Z' }, 'workflow_dispatch', at('2026-11-29T15:00:00Z')).reason, 'USAGE_SNAPSHOT_INVALID');
  assert.equal(mediaTransferAdmission({ ...snap, egress: { usedGb: 200, quotaGb: 250 } }, 'workflow_dispatch', at('2026-11-29T15:00:00Z')).reason, 'EGRESS_HEADROOM_INSUFFICIENT');
  assert.equal(mediaTransferAdmission({ ...snap, cachedEgress: { usedGb: 'x', quotaGb: 250 } }, 'workflow_dispatch', at('2026-11-29T15:00:00Z')).reason, 'EGRESS_HEADROOM_INSUFFICIENT');
  assert.equal(mediaSlotEligible('fixture', at('2026-11-29T12:00:00Z')), false);
});
