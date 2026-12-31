/**
 * Certificación multimedia persistente y gate de dos ventanas elegibles consecutivas (#320 Decisión 1).
 *
 * REGLAS INMUTABLES:
 * - NO aumenta cuotas de transferencia, NO modifica límites mensuales ni borra historial.
 * - Distingue explícitamente verificación directa, evidencia reutilizada, bloqueo de ejecución,
 *   certificado vencido, archivo modificado, archivo incompatible y fallo auténtico.
 * - Nunca presenta una comprobación HEAD como una descarga completa nueva.
 * - Una ventana elegible fallida reinicia la secuencia; cualquier fallo intermedio de seguridad,
 *   integridad o propiedad invalida la certificación.
 */
import { PRODUCTS, type Cycle, type Product } from './model';
import { mediaSlotEligible } from './media-budget';

export type MediaCertStatus =
  | 'DIRECT_VERIFICATION'
  | 'REUSED_VALID_CERTIFICATE'
  | 'EXECUTION_BLOCKED'
  | 'CERTIFICATE_EXPIRED'
  | 'FILE_MODIFIED'
  | 'FILE_INCOMPATIBLE'
  | 'AUTHENTIC_FAILURE';

const MEDIA_CHECK_IDS = ['download-sample', 'playback-sample', 'full-file-integrity'] as const;
const SECURITY_OR_INTEGRITY_RE = /MEDIA_MP4_(TRUNCATED|INVALID|MISSING)|MEDIA_COMPLETE_DECODE_OR_PRODUCT_FAILED|MEDIA_COMPLETE_RESPONSE_MISMATCH|MEDIA_BODY_(OVERFLOW|TRUNCATED)|OWNERSHIP|UNAUTHORIZED|FORBIDDEN|PROPERTY|INTEGRITY/i;

export function classifyMediaCheckDetail(state: string, detail: string): MediaCertStatus {
  if (state === 'PASS') {
    if (/revalidated|cached proof|prior receipt|reused/i.test(detail)) return 'REUSED_VALID_CERTIFICATE';
    return 'DIRECT_VERIFICATION';
  }
  if (/MEDIA_LENGTH_NOT_ADMITTED|MEDIA_VERSION_OR_TYPE_UNVERIFIED|MEDIA_COMPLETE_RESPONSE_MISMATCH/i.test(detail)) {
    return 'FILE_MODIFIED';
  }
  if (/MEDIA_MP4_|MEDIA_COMPLETE_DECODE_OR_PRODUCT_FAILED/i.test(detail)) {
    return state === 'FAIL' ? 'AUTHENTIC_FAILURE' : 'FILE_INCOMPATIBLE';
  }
  if (/EXPIRED|OUT_OF_CYCLE/i.test(detail)) return 'CERTIFICATE_EXPIRED';
  if (state === 'FAIL') return 'AUTHENTIC_FAILURE';
  return 'EXECUTION_BLOCKED';
}

export type WindowCheckResult = {
  eligible: boolean;
  cycleId: string;
  sha: string | null;
  passedAllFourProducts: boolean;
  passedAllTwelveMediaChecks: boolean;
  hasMandatoryFailure: boolean;
  hasNonScheduleMandatoryBlock: boolean;
  hasSecurityOrIntegrityFailure: boolean;
  disqualifyingReasons: string[];
};

export function evaluateMediaWindow(cycle: Cycle): WindowCheckResult {
  const eligible = cycle.trigger === 'schedule' && mediaSlotEligible({
    trigger: cycle.trigger,
    cycleId: cycle.id,
    priorOperatorCyclesToday: 0,
  });
  const disqualifyingReasons: string[] = [];
  const hasSecurityOrIntegrityFailure = cycle.checks.some(
    (c) => c.state === 'FAIL' && SECURITY_OR_INTEGRITY_RE.test(`${c.id} ${c.detail}`),
  );
  const hasMandatoryFailure = cycle.checks.some((c) => c.state === 'FAIL');
  const mediaChecks = cycle.checks.filter(
    (c) => PRODUCTS.includes(c.product as Product) && MEDIA_CHECK_IDS.includes(c.id as (typeof MEDIA_CHECK_IDS)[number]),
  );
  const passedProducts = new Set(
    PRODUCTS.filter((p) =>
      MEDIA_CHECK_IDS.every((id) => mediaChecks.some((c) => c.product === p && c.id === id && c.state === 'PASS')),
    ),
  );
  const passedAllFourProducts = passedProducts.size === PRODUCTS.length;
  const passedAllTwelveMediaChecks =
    passedAllFourProducts && mediaChecks.filter((c) => c.state === 'PASS').length >= PRODUCTS.length * MEDIA_CHECK_IDS.length;

  const hasNonScheduleMandatoryBlock = cycle.checks.some((c) => {
    if (c.state !== 'BLOCKED') return false;
    // Only off-window schedule media denials and unpersisted read-only provider snapshots are excluded here.
    if (MEDIA_CHECK_IDS.includes(c.id as (typeof MEDIA_CHECK_IDS)[number]) && !eligible && /MEDIA_ADMISSION_DENIED|NOT_A_MEDIA_SLOT_OR_ALLOWANCE_USED/i.test(c.detail)) {
      return false;
    }
    return true;
  });

  if (hasSecurityOrIntegrityFailure) disqualifyingReasons.push('SECURITY_OR_INTEGRITY_FAILURE');
  if (hasMandatoryFailure) disqualifyingReasons.push('MANDATORY_FAILURE');
  if (eligible && !passedAllTwelveMediaChecks) disqualifyingReasons.push('INCOMPLETE_MEDIA_CONTROLS');
  if (!eligible && hasNonScheduleMandatoryBlock) disqualifyingReasons.push('NON_SCHEDULE_INTERMEDIATE_BLOCK');

  return {
    eligible,
    cycleId: cycle.id,
    sha: cycle.sha ?? null,
    passedAllFourProducts,
    passedAllTwelveMediaChecks,
    hasMandatoryFailure,
    hasNonScheduleMandatoryBlock,
    hasSecurityOrIntegrityFailure,
    disqualifyingReasons,
  };
}

export type ConsecutiveWindowDecision = {
  certified: boolean;
  consecutiveEligiblePassed: number;
  requiredEligibleWindows: 2;
  targetSha: string | null;
  invalidatedReason: string | null;
  windows: WindowCheckResult[];
};

/**
 * Evalúa la secuencia cronológica real de ciclos `schedule` (no manuales).
 * Requiere 2 ventanas multimedia elegibles consecutivas sobre el mismo SHA productivo,
 * 4/4 productos y 12/12 controles multimedia acreditados, sin fallos obligatorios
 * ni bloqueos ajenos al horario intermedios.
 */
export function evaluateConsecutiveMediaWindows(
  cycles: readonly Cycle[],
  targetSha: string | null,
): ConsecutiveWindowDecision {
  const scheduleCycles = cycles
    .filter((c) => c.trigger === 'schedule')
    .sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));

  let streak = 0;
  let invalidatedReason: string | null = null;
  const windows: WindowCheckResult[] = [];

  for (const cycle of scheduleCycles) {
    const w = evaluateMediaWindow(cycle);
    windows.push(w);

    if (w.hasSecurityOrIntegrityFailure || w.hasMandatoryFailure) {
      streak = 0;
      invalidatedReason = w.hasSecurityOrIntegrityFailure ? 'SECURITY_OR_INTEGRITY_FAILURE' : 'MANDATORY_FAILURE';
      continue;
    }

    if (!w.eligible) {
      if (w.hasNonScheduleMandatoryBlock) {
        streak = 0;
        invalidatedReason = 'NON_SCHEDULE_INTERMEDIATE_BLOCK';
      }
      continue;
    }

    if (!targetSha || w.sha !== targetSha) {
      streak = 0;
      invalidatedReason = 'SHA_MISMATCH';
      continue;
    }

    if (w.passedAllFourProducts && w.passedAllTwelveMediaChecks) {
      streak += 1;
      invalidatedReason = null;
    } else {
      streak = 0;
      invalidatedReason = 'ELIGIBLE_WINDOW_NOT_PASSED';
    }
  }

  return {
    certified: streak >= 2 && Boolean(targetSha),
    consecutiveEligiblePassed: streak,
    requiredEligibleWindows: 2,
    targetSha,
    invalidatedReason: streak >= 2 ? null : invalidatedReason,
    windows,
  };
}
