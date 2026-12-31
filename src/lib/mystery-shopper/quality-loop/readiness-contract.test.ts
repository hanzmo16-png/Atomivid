import assert from 'node:assert/strict';
import test from 'node:test';
import {
  evaluateExecutionAdmission,
  evaluateInfrastructureReadiness,
  type ExecutionAdmissionInput,
  type ProviderProbeEvidence,
} from './readiness-contract';

const healthyProbe = (overrides: Partial<ProviderProbeEvidence> = {}): ProviderProbeEvidence => ({
  provider: 'runway',
  configured: true,
  credentialsPresent: true,
  authenticated: true,
  httpStatus: 200,
  modelExists: true,
  modelCompatible: true,
  balanceOrQuotaRemaining: 52.2,
  unit: 'usd',
  evidenceFresh: true,
  effectivePlan: 'api',
  serviceAvailable: true,
  budgetAuthorized: true,
  dependenciesVerified: true,
  restrictions: [],
  ...overrides,
});

const healthyAdmission = (overrides: Partial<ExecutionAdmissionInput> = {}): ExecutionAdmissionInput => ({
  product: 'youtube',
  infrastructure: evaluateInfrastructureReadiness('youtube', [healthyProbe()]),
  userVerified: true,
  ownershipVerified: true,
  entitlementVerified: true,
  creditsAvailable: 130,
  creditsRequired: 65,
  balanceSufficient: true,
  budgetWithinCap: true,
  providerPinned: true,
  modelPinnedAndActive: true,
  reservationAcquired: true,
  idempotencyUnique: true,
  concurrencyWithinLimit: true,
  retryPolicySafe: true,
  doubleChargeProtected: true,
  transactionConsistent: true,
  atomicAdmissionCommitted: true,
  dependenciesVerified: true,
  ...overrides,
});

test('Nivel A y Nivel B positivos sin exigir trabajo comercial processing', () => {
  const infra = evaluateInfrastructureReadiness('youtube', [healthyProbe()]);
  assert.equal(infra.state, 'READY');
  assert.equal(infra.requiresProcessingJob, false);
  assert.equal(infra.http200AloneAuthorizesExecution, false);

  const adm = evaluateExecutionAdmission(healthyAdmission({ infrastructure: infra }));
  assert.equal(adm.state, 'ADMITTED');
  assert.equal(adm.paidCallsAllowed, true);
});

test('todos los escenarios negativos y UNKNOWN bloquean ejecución pagada', () => {
  // 1. Proveedor desconectado
  assert.equal(evaluateInfrastructureReadiness('reels', [healthyProbe({ serviceAvailable: false })]).state, 'BLOCKED');
  // 2. Credencial inválida
  assert.equal(evaluateInfrastructureReadiness('reels', [healthyProbe({ authenticated: false })]).state, 'BLOCKED');
  // 3. Saldo insuficiente
  assert.equal(evaluateInfrastructureReadiness('video-podcast', [healthyProbe({ balanceOrQuotaRemaining: 0 })]).state, 'BLOCKED');
  // 4. Cuota desconocida (HTTP 200 de catálogo nunca acredita saldo)
  const unknownQuota = evaluateInfrastructureReadiness('youtube', [
    healthyProbe({ provider: 'gemini', httpStatus: 200, balanceOrQuotaRemaining: null, unit: 'catalog_only' }),
  ]);
  assert.equal(unknownQuota.state, 'UNKNOWN');
  assert.equal(unknownQuota.financialCapacityVerified, false);
  assert.equal(evaluateExecutionAdmission(healthyAdmission({ infrastructure: unknownQuota })).paidCallsAllowed, false);
  // 5. Modelo retirado
  assert.equal(evaluateInfrastructureReadiness('youtube', [healthyProbe({ modelExists: false })]).state, 'BLOCKED');
  // 6. Presupuesto agotado
  assert.equal(evaluateInfrastructureReadiness('audio-podcast', [healthyProbe({ budgetAuthorized: false })]).state, 'BLOCKED');
  // 7. Evidencia vencida
  assert.equal(evaluateInfrastructureReadiness('audio-podcast', [healthyProbe({ evidenceFresh: false })]).state, 'UNKNOWN');
  // 8. Intento duplicado
  assert.equal(evaluateExecutionAdmission(healthyAdmission({ idempotencyUnique: false })).paidCallsAllowed, false);
  // 9. Identidad incorrecta
  assert.equal(evaluateExecutionAdmission(healthyAdmission({ ownershipVerified: false })).paidCallsAllowed, false);
  // 10. Dependencia no verificable
  assert.equal(evaluateExecutionAdmission(healthyAdmission({ dependenciesVerified: false })).paidCallsAllowed, false);
  // 11. Balance UNKNOWN en Nivel B nunca autoriza pago aunque Nivel A sea READY
  assert.equal(evaluateExecutionAdmission(healthyAdmission({ balanceSufficient: null })).paidCallsAllowed, false);
});
