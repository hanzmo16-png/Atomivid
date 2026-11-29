// Bounded production media reads for the AQL (#320 A). Admission is derived from an owner-supplied
// Supabase usage snapshot (docs/budget/supabase-usage-snapshot.json), never from a trigger alone.
// Spend cap is DISABLED on the org, so the plan must stay far inside the free quota: any doubt → deny.
export const MEDIA_SAMPLE_BYTES = 262_144; // media.ts Range limit per file (≤ 1 MB/file, pt988u)
export const MEDIA_PRODUCTS = 4;
export const AUTOMATIC_PROBES_PER_DAY = 4; // :23 tick of 00/06/12/18 UTC only
export const OPERATOR_PROBES_PER_DAY_ALLOWANCE = 4; // headroom reserved for operator-launched runs
export const MONTHLY_AUTHORIZED_BYTES = 2 * 1024 ** 3; // ≤ 2 GB/month (pt988u)
export const MIN_REMAINING_FRACTION = 0.5; // each quota must keep ≥ 50 % free in the snapshot

type Quota = { usedGb?: unknown; quotaGb?: unknown };
export type UsageSnapshot = { version?: unknown; cycleStart?: unknown; cycleEnd?: unknown; capturedAt?: unknown; egress?: Quota; cachedEgress?: Quota };
export type MediaAdmission = { allowed: boolean; reason: string; plannedMonthlyBytes: number };

/** Worst-case bytes per billing month if every automatic and reserved operator probe reads its full sample. */
export const plannedMonthlyBytes = () => (AUTOMATIC_PROBES_PER_DAY + OPERATOR_PROBES_PER_DAY_ALLOWANCE) * 31 * MEDIA_PRODUCTS * MEDIA_SAMPLE_BYTES;

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
function quotaOk(q: Quota | undefined): boolean {
  const used = num(q?.usedGb), quota = num(q?.quotaGb);
  return used !== null && quota !== null && quota > 0 && used <= quota * (1 - MIN_REMAINING_FRACTION) && plannedMonthlyBytes() / 1024 ** 3 < (quota - used) * 0.01;
}

/** Trigger cadence: operator runs, or the automatic :23 tick of 00/06/12/18 UTC (4/day). Never deployment_status. */
export function mediaSlotEligible(trigger: string, now: Date): boolean {
  if (trigger === 'workflow_dispatch') return true;
  if (trigger !== 'schedule' && trigger !== 'repository_dispatch') return false;
  return now.getUTCHours() % 6 === 0 && now.getUTCMinutes() < 30;
}

export function mediaTransferAdmission(snapshot: unknown, trigger: string, now: Date): MediaAdmission {
  const planned = plannedMonthlyBytes();
  const s = (snapshot && typeof snapshot === 'object' ? snapshot : {}) as UsageSnapshot;
  const deny = (reason: string): MediaAdmission => ({ allowed: false, reason, plannedMonthlyBytes: planned });
  if (s.version !== 'supabase-usage-snapshot/1') return deny('USAGE_SNAPSHOT_MISSING');
  const start = Date.parse(String(s.cycleStart)), end = Date.parse(String(s.cycleEnd)), captured = Date.parse(String(s.capturedAt));
  if (![start, end, captured].every(Number.isFinite) || !(start <= captured && captured < end)) return deny('USAGE_SNAPSHOT_INVALID');
  // A snapshot only speaks for its own billing cycle; a new cycle needs a new owner snapshot.
  if (now.getTime() < start || now.getTime() >= end) return deny('USAGE_SNAPSHOT_OUT_OF_CYCLE');
  if (!quotaOk(s.egress) || !quotaOk(s.cachedEgress)) return deny('EGRESS_HEADROOM_INSUFFICIENT');
  if (planned > MONTHLY_AUTHORIZED_BYTES) return deny('PLAN_EXCEEDS_AUTHORIZED_MONTHLY_BYTES');
  if (!mediaSlotEligible(trigger, now)) return deny('NOT_A_MEDIA_SLOT');
  return { allowed: true, reason: 'ADMITTED', plannedMonthlyBytes: planned };
}
