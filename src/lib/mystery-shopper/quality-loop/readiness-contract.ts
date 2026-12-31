/**
 * Separación formal Nivel A (disponibilidad de infraestructura de solo lectura)
 * vs Nivel B (admisión atómica para ejecución real pagada) (#320 Decisión 2).
 *
 * INVARIANTES DE SEGURIDAD:
 * 1. HTTP 200 NUNCA acredita por sí solo capacidad financiera ni autorización de ejecución.
 * 2. Nivel A NO exige un trabajo comercial actualmente `processing`.
 * 3. Nivel A `READY` NUNCA equivale a Nivel B `ADMITTED`.
 * 4. `UNKNOWN` en cualquier requisito obligatorio de Nivel B SIEMPRE bloquea la ejecución pagada.
 */
import type { Product } from './model';

export type ReadinessState = 'READY' | 'DEGRADED' | 'BLOCKED' | 'UNKNOWN';
export type AdmissionState = 'ADMITTED' | 'DENIED';

export type ProviderProbeEvidence = {
  provider: string;
  configured: boolean;
  credentialsPresent: boolean;
  authenticated: boolean;
  httpStatus: number | null;
  modelExists: boolean;
  modelCompatible: boolean;
  /** null cuando el proveedor no expone saldo/cuota verificable */
  balanceOrQuotaRemaining: number | null;
  unit: 'usd' | 'credits' | 'characters' | 'catalog_only' | 'unknown';
  evidenceFresh: boolean;
  effectivePlan: string | null;
  serviceAvailable: boolean;
  budgetAuthorized: boolean;
  dependenciesVerified: boolean;
  restrictions: string[];
};

export type InfrastructureReadinessReport = {
  level: 'A_READ_ONLY_INFRASTRUCTURE';
  product: Product;
  state: ReadinessState;
  requiresProcessingJob: false;
  http200AloneAuthorizesExecution: false;
  checkedProviders: string[];
  reasons: string[];
  evidenceFresh: boolean;
  financialCapacityVerified: boolean;
};

export type ExecutionAdmissionInput = {
  product: Product;
  infrastructure: InfrastructureReadinessReport;
  userVerified: boolean;
  ownershipVerified: boolean;
  entitlementVerified: boolean;
  creditsAvailable: number | null;
  creditsRequired: number;
  balanceSufficient: boolean | null;
  budgetWithinCap: boolean | null;
  providerPinned: boolean;
  modelPinnedAndActive: boolean;
  reservationAcquired: boolean;
  idempotencyUnique: boolean;
  concurrencyWithinLimit: boolean;
  retryPolicySafe: boolean;
  doubleChargeProtected: boolean;
  transactionConsistent: boolean;
  atomicAdmissionCommitted: boolean;
  dependenciesVerified: boolean;
};

export type ExecutionAdmissionDecision = {
  level: 'B_ATOMIC_EXECUTION_ADMISSION';
  product: Product;
  state: AdmissionState;
  paidCallsAllowed: boolean;
  reasons: string[];
};

/**
 * NIVEL A — Disponibilidad de infraestructura de solo lectura.
 * No exige trabajo `processing`, no crea reservas y no autoriza gasto.
 */
export function evaluateInfrastructureReadiness(
  product: Product,
  probes: readonly ProviderProbeEvidence[],
): InfrastructureReadinessReport {
  const reasons: string[] = [];
  if (!probes.length) {
    return {
      level: 'A_READ_ONLY_INFRASTRUCTURE',
      product,
      state: 'UNKNOWN',
      requiresProcessingJob: false,
      http200AloneAuthorizesExecution: false,
      checkedProviders: [],
      reasons: ['NO_PROVIDER_PROBES'],
      evidenceFresh: false,
      financialCapacityVerified: false,
    };
  }

  let hasHardBlock = false;
  let hasUnknown = false;
  let allFresh = true;
  let financialCapacityVerified = true;

  for (const p of probes) {
    if (!p.configured) {
      hasHardBlock = true;
      reasons.push(`${p.provider}:NOT_CONFIGURED`);
    }
    if (!p.credentialsPresent) {
      hasHardBlock = true;
      reasons.push(`${p.provider}:MISSING_CREDENTIALS`);
    }
    if (!p.authenticated) {
      hasHardBlock = true;
      reasons.push(`${p.provider}:AUTH_FAILED`);
    }
    if (!p.serviceAvailable) {
      hasHardBlock = true;
      reasons.push(`${p.provider}:SERVICE_DISCONNECTED`);
    }
    if (!p.modelExists || !p.modelCompatible) {
      hasHardBlock = true;
      reasons.push(`${p.provider}:MODEL_RETIRED_OR_INCOMPATIBLE`);
    }
    if (!p.budgetAuthorized) {
      hasHardBlock = true;
      reasons.push(`${p.provider}:BUDGET_EXHAUSTED_OR_UNAUTHORIZED`);
    }
    if (!p.evidenceFresh) {
      allFresh = false;
      hasUnknown = true;
      reasons.push(`${p.provider}:EVIDENCE_EXPIRED`);
    }
    if (!p.dependenciesVerified) {
      hasUnknown = true;
      reasons.push(`${p.provider}:DEPENDENCIES_UNVERIFIED`);
    }
    if (p.unit === 'catalog_only' || p.unit === 'unknown' || p.balanceOrQuotaRemaining === null) {
      // HTTP 200 catalog access never certifies financial capacity.
      financialCapacityVerified = false;
      hasUnknown = true;
      reasons.push(`${p.provider}:QUOTA_OR_BALANCE_UNKNOWN`);
    } else if (p.balanceOrQuotaRemaining <= 0) {
      financialCapacityVerified = false;
      hasHardBlock = true;
      reasons.push(`${p.provider}:INSUFFICIENT_BALANCE`);
    }
    if (p.restrictions.length > 0) {
      hasHardBlock = true;
      reasons.push(`${p.provider}:RESTRICTED:${p.restrictions.join(',')}`);
    }
  }

  const state: ReadinessState = hasHardBlock ? 'BLOCKED' : hasUnknown ? 'UNKNOWN' : 'READY';
  return {
    level: 'A_READ_ONLY_INFRASTRUCTURE',
    product,
    state,
    requiresProcessingJob: false,
    http200AloneAuthorizesExecution: false,
    checkedProviders: probes.map((p) => p.provider),
    reasons,
    evidenceFresh: allFresh,
    financialCapacityVerified,
  };
}

/**
 * NIVEL B — Admisión atómica para ejecución real pagada.
 * Falla en cerrado: `UNKNOWN` o cualquier requisito incompleto deniega el pago.
 */
export function evaluateExecutionAdmission(
  input: ExecutionAdmissionInput,
): ExecutionAdmissionDecision {
  const reasons: string[] = [];

  if (input.infrastructure.state !== 'READY') {
    reasons.push(`INFRASTRUCTURE_${input.infrastructure.state}`);
  }
  if (!input.userVerified) reasons.push('USER_UNVERIFIED');
  if (!input.ownershipVerified) reasons.push('OWNERSHIP_MISMATCH');
  if (!input.entitlementVerified) reasons.push('ENTITLEMENT_UNVERIFIED');
  if (input.creditsAvailable === null || !Number.isFinite(input.creditsAvailable)) {
    reasons.push('CREDITS_UNKNOWN');
  } else if (input.creditsAvailable < input.creditsRequired) {
    reasons.push('CREDITS_INSUFFICIENT');
  }
  if (input.balanceSufficient !== true) reasons.push('BALANCE_UNVERIFIED_OR_INSUFFICIENT');
  if (input.budgetWithinCap !== true) reasons.push('BUDGET_CAP_EXCEEDED_OR_UNKNOWN');
  if (!input.providerPinned) reasons.push('PROVIDER_NOT_PINNED');
  if (!input.modelPinnedAndActive) reasons.push('MODEL_RETIRED_OR_UNPINNED');
  if (!input.reservationAcquired) reasons.push('RESERVATION_NOT_ACQUIRED');
  if (!input.idempotencyUnique) reasons.push('DUPLICATE_ATTEMPT');
  if (!input.concurrencyWithinLimit) reasons.push('CONCURRENCY_LIMIT_EXCEEDED');
  if (!input.retryPolicySafe) reasons.push('RETRY_POLICY_UNSAFE');
  if (!input.doubleChargeProtected) reasons.push('DOUBLE_CHARGE_PROTECTION_MISSING');
  if (!input.transactionConsistent) reasons.push('TRANSACTION_INCONSISTENT');
  if (!input.atomicAdmissionCommitted) reasons.push('ATOMIC_ADMISSION_NOT_COMMITTED');
  if (!input.dependenciesVerified) reasons.push('DEPENDENCIES_UNVERIFIED');

  const admitted = reasons.length === 0;
  return {
    level: 'B_ATOMIC_EXECUTION_ADMISSION',
    product: input.product,
    state: admitted ? 'ADMITTED' : 'DENIED',
    paidCallsAllowed: admitted,
    reasons,
  };
}
