/** Paid repair precheck. AQL evidence is read-only; the existing Cost Guard is still the
 * sole reservation authority. A failure of funds/capacity is never a code-repair trigger.
 * No network, ledger mutation, AQL claim or repair is performed by this decision. */
import type { Queue } from '../mystery-shopper/quality-loop/model';
import { isFreshAuthenticCycle } from '../mystery-shopper/quality-loop/frontier-quality';

export function aqlSentinelBlock(queue: Queue | null, defectId: string | null | undefined, baseSha: string, now: string): string | null {
  if (!defectId || !queue || queue.version !== 'quality-loop/1' || !Array.isArray(queue.cycles) || !Array.isArray(queue.defects)) return 'AQL_EVIDENCE_UNAVAILABLE';
  if (queue.enabled !== true) return 'AQL_STOPPED';
  const cycle = [...queue.cycles].reverse().find(c => c.scope !== 'fixture');
  if (!isFreshAuthenticCycle(cycle, now) || cycle.sha !== baseSha || cycle.sentinel !== 'READ') return 'AQL_OR_SENTINEL_STALE';
  const defect = queue.defects.find(d => d.id === defectId);
  if (!defect || defect.state !== 'DETECTED' || defect.claim || defect.sha !== baseSha || defect.lastSeen !== cycle.finishedAt || !Array.isArray(defect.checkIds)) return 'AQL_DEFECT_NOT_CURRENT_OR_ALREADY_OWNED';
  if (queue.defects.some(d => d.id !== defectId && d.module === defect.module && d.claim && Date.parse(d.claim.expiresAt) > Date.parse(now))) return 'AQL_MODULE_ALREADY_OWNED';
  const checks = cycle.checks.filter(c => c.product === defect.product);
  if (!checks.some(c => defect.checkIds.includes(c.id) && c.state === 'FAIL' && c.id !== 'provider-readiness')) return 'AQL_NO_CURRENT_CODE_FAILURE';
  if (defect.checkIds.includes('provider-readiness')) return 'AQL_RESOURCE_FAILURE_NOT_REPAIRABLE';
  // For product work only, require an actual observed Sentinel readiness check. No inferred wallet/authorization.
  const ready = checks.filter(c => c.id === 'provider-readiness');
  if (ready.length !== 1 || ready[0].state !== 'PASS') return 'AQL_RESOURCE_READINESS_UNVERIFIED';
  if (!['qa-auth', 'deployed-sha', 'deployment-sha-stability'].every(id => cycle.checks.filter(c => c.product === 'account-nav' && c.id === id && c.state === 'PASS').length === 1)) return 'AQL_DEPLOYMENT_UNVERIFIED';
  return null;
}
