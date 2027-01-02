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

/** Media slots: the automatic `cron-<slot>` cycles whose slot starts at 00/06/12/18 UTC (the :23 tick, 4/day,
 * from the validated dispatch slot, never the wall clock), or an operator run while fewer than
 * OPERATOR_PROBES_PER_DAY_ALLOWANCE operator cycles already ran that UTC day (persisted cycle history). */
export type MediaRun = { trigger: string; cycleId: string; priorOperatorCyclesToday: number };
export function mediaSlotEligible(run: MediaRun): boolean {
  const slot = /^cron-(\d{4}-\d{2}-\d{2}T(\d{2}):(00|30):00\.000Z)$/.exec(run.cycleId);
  if (slot) return Number(slot[2]) % 6 === 0 && slot[3] === '00';
  if (run.trigger === 'workflow_dispatch' && /^manual-\d+$/.test(run.cycleId))
    return Number.isSafeInteger(run.priorOperatorCyclesToday) && run.priorOperatorCyclesToday >= 0 && run.priorOperatorCyclesToday < OPERATOR_PROBES_PER_DAY_ALLOWANCE;
  return false;
}

/** Operator cycles already recorded for the UTC day of `now` (unknown history counts as exhausted). */
export function priorOperatorCyclesToday(cycles: unknown, now: Date): number {
  if (!Array.isArray(cycles)) return OPERATOR_PROBES_PER_DAY_ALLOWANCE;
  const day = now.toISOString().slice(0, 10);
  return cycles.filter(c => c && typeof c === 'object' && /^manual-/.test(String((c as { id?: unknown }).id)) && String((c as { startedAt?: unknown }).startedAt).slice(0, 10) === day).length;
}

export function mediaTransferAdmission(snapshot: unknown, run: MediaRun, now: Date): MediaAdmission {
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
  if (!mediaSlotEligible(run)) return deny('NOT_A_MEDIA_SLOT_OR_ALLOWANCE_USED');
  return { allowed: true, reason: 'ADMITTED', plannedMonthlyBytes: planned };
}

/**
 * Clave de ventana automática de 6 h (`YYYY-MM-DDTHH`, HH ∈ {00,06,12,18}).
 */
export function mediaWindowKey(cycleId: string): string | null {
  const m = /^cron-(\d{4}-\d{2}-\d{2})T(\d{2}):(00|30):00\.000Z$/.exec(cycleId);
  if (!m) return null;
  const h = Number(m[2]);
  if (!Number.isInteger(h) || h < 0 || h > 23) return null;
  const bucket = Math.floor(h / 6) * 6;
  return `${m[1]}T${String(bucket).padStart(2, '0')}`;
}

/**
 * Tolerancia acotada a retrasos reales de cron en GitHub Actions (ej. tick 06:23 entregado
 * a las 06:49 -> slot 06:30): admite un slot :30 de la hora 00/06/12/18 SOLO si ningún otro
 * ciclo `schedule` ya usó esa misma ventana de 6 h. Conserva el tope exacto de 4 ventanas/día.
 */
export function delayedMediaSlotEligible(
  run: MediaRun,
  priorCycles: readonly { id?: unknown; trigger?: unknown }[],
): boolean {
  if (mediaSlotEligible(run)) return true;
  if (run.trigger !== 'schedule') return false;
  const m = /^cron-(\d{4}-\d{2}-\d{2})T(\d{2}):30:00\.000Z$/.exec(run.cycleId);
  if (!m || Number(m[2]) % 6 !== 0) return false;
  const targetWindow = mediaWindowKey(run.cycleId);
  if (!targetWindow) return false;
  const alreadyUsed = priorCycles.some((c) => {
    const id = String(c?.id ?? '');
    return id !== run.cycleId && c?.trigger === 'schedule' && mediaWindowKey(id) === targetWindow && /^cron-\d{4}-\d{2}-\d{2}T(00|06|12|18):(00|30):00\.000Z$/.test(id);
  });
  return !alreadyUsed;
}

