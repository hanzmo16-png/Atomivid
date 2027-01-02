/** Read-only reporting. A wallet observation never decides whether an observed function passed.
 * This projection neither admits paid work nor changes historical checks, reservations or STOP.
 */
import type { Cycle, Product } from './model';

const PRODUCTS: readonly Product[] = ['youtube', 'reels', 'audio-podcast', 'video-podcast'];
const FINANCIAL = new Set(['BALANCE_UNKNOWN', 'BALANCE_STALE', 'BALANCE_ESTIMATED', 'FREE_CAPACITY_UNKNOWN', 'FREE_CAPACITY_NOT_POSITIVE', 'CROSS_PRODUCT_LEDGER_UNVERIFIED']);
const TECHNICAL = new Set(['PRODUCTION_PLAN_UNVERIFIED', 'SELECTED_PLAN_EXECUTION_UNVERIFIED', 'SELECTED_PLAN_UNVERIFIED', 'NO_ACTIVE_SELECTED_PLAN', 'SELECTED_PLAN_QUERY_FAILED', 'MULTIPLE_ACTIVE_SELECTIONS', 'SELECTION_IDENTITY_OR_CLOCK_UNVERIFIED', 'SELECTION_EVIDENCE_INVALID', 'SELECTED_PLAN_CHANGED_DURING_OBSERVATION', 'EXECUTION_DEPENDENCIES_UNVERIFIED', 'RECORDED_RESOURCE_UNVERIFIED', 'WORKER_CAPACITY_UNVERIFIED_OR_UNAVAILABLE', 'WORKER_COVERAGE_UNVERIFIED']);
const MIXED = new Set(['OBSERVATION_MISSING', 'ADMISSION_UNVERIFIED_OR_REFUSED', 'RESOURCE_OR_CROSS_PRODUCT_COVERAGE_UNVERIFIED']);
export const OBSERVED_LABEL = { PASS: 'Aprobadas en el alcance observado', FAIL: 'Fallo funcional observado', PENDING: 'Verificación funcional pendiente' } as const;

export function certificationReport(cycle: Cycle | null | undefined, now: string) {
  const age = cycle ? Date.parse(now) - Date.parse(cycle.finishedAt) : NaN;
  const authentic = !!cycle && cycle.scope === 'authenticated-readonly' && cycle.trigger !== 'fixture'
    && cycle.authenticated && /^[a-f0-9]{40}$/.test(cycle.sha ?? '') && cycle.sha === cycle.runnerSha
    && Number.isFinite(age) && age >= 0 && age <= 75 * 60_000;
  const globalIds = ['qa-auth', 'deployed-sha', 'deployment-sha-stability'];
  return PRODUCTS.map(product => {
    const checks = cycle?.checks.filter(c => c.product === product) ?? [];
    const functional = checks.filter(c => c.id !== 'provider-readiness');
    const shared = cycle?.checks.filter(c => c.product === 'account-nav' && (globalIds.includes(c.id) || c.id.startsWith('deployment-sha'))) ?? [];
    const required = [...[412, 1440].flatMap(width => [`route-${product}-${width}`, `layout-${product}-${width}`]), 'download-sample', 'playback-sample', 'full-file-integrity'];
    const missing = required.filter(id => !functional.some(c => c.id === id && c.state === 'PASS'));
    const sharedComplete = globalIds.every(id => shared.some(c => c.id === id && c.state === 'PASS'));
    const failed = [...functional, ...shared].some(c => c.state === 'FAIL');
    const blocked = [...functional, ...shared].some(c => c.state === 'BLOCKED');
    const state = authentic && failed ? 'FAIL' : authentic && sharedComplete && !blocked && !missing.length ? 'PASS' : 'PENDING';
    const providerChecks = checks.filter(c => c.id === 'provider-readiness');
    const provider = providerChecks.length === 1 ? providerChecks[0] : undefined;
    // Only parse the exact machine-authored diagnostic format. Unknown text is never financial-only.
    const match = provider?.detail.match(/^Resource evidence unverified: ([A-Z_, ]+); no provider calls made$/);
    const codes = match ? [...new Set(match[1].split(',').map(s => s.trim()))] : [];
    const known = codes.every(code => FINANCIAL.has(code) || TECHNICAL.has(code) || MIXED.has(code));
    const unknown = provider?.state !== 'PASS' && (!match || !known || !codes.length);
    return {
      product,
      observedFunctionality: { state, label: OBSERVED_LABEL[state], scope: 'READONLY_UI_AND_EXISTING_MEDIA' as const,
        missingChecks: missing, failedChecks: [...functional, ...shared].filter(c => c.state === 'FAIL').map(c => c.id),
        // IDs already belong to the public check vocabulary; no balances or upstream messages.
        blockedChecks: [...functional, ...shared].filter(c => c.state === 'BLOCKED').map(c => c.id) },
      newGeneration: { state: 'NOT_EVALUATED' as const, label: 'Generación nueva: no evaluada en este ciclo',
        reason: 'El ciclo de solo lectura no crea trabajos; los archivos existentes no certifican una generación nueva.' },
      financialAudit: { state: 'PENDING' as const, label: 'Auditoría financiera pendiente',
        observations: authentic ? codes.filter(code => FINANCIAL.has(code)) : [],
        reason: 'Una lectura de disponibilidad no sustituye la auditoría de saldos, reservas y consumos.' },
      providerObservation: {
        state: authentic && provider?.state === 'PASS' ? 'OBSERVED_READY' as const : 'UNVERIFIED' as const,
        scope: authentic && provider?.state === 'PASS'
          ? (provider.detail.startsWith('Level A READY') ? 'LEVEL_A_READ_ONLY_INFRASTRUCTURE' as const : 'OBSERVED_PROVIDER_ONLY' as const)
          : 'UNVERIFIED' as const,
        executionAdmitted: false as const,
        balanceSufficiencyVerified: false as const,
        technical: authentic ? codes.filter(code => TECHNICAL.has(code)) : [],
        unresolved: !authentic || unknown ? ['RESOURCE_OR_CROSS_PRODUCT_COVERAGE_UNVERIFIED'] : codes.filter(code => MIXED.has(code)),
      },
    };
  });
}

/** Same explanation for GitHub summaries and the admin panel; never changes the runner's exit code. */
export function certificationMarkdown(cycle: Cycle, now: string): string {
  const rows = certificationReport(cycle, now);
  return '\n### Certificación funcional y auditoría financiera\n\n'
    + '| Producto | Interfaz y archivos existentes | Generación nueva | Auditoría financiera |\n|---|---|---|---|\n'
    + rows.map(r => `| ${r.product} | ${r.observedFunctionality.label} | No evaluada en este ciclo | Pendiente |`).join('\n')
    + '\n\nLos saldos no invalidan una función observada. Una generación nueva requiere su propia prueba real; esta tabla no autoriza gasto. Los controles originales y sus bloqueos se conservan.\n';
}

/** A client may expire server evidence, but may never upgrade a server refusal using its clock. */
export function clientCertificationReport(cycle: Cycle | null | undefined, now: string, server: ReturnType<typeof certificationReport> | undefined) {
  return certificationReport(cycle, now).map(row => {
    if (row.observedFunctionality.state !== 'PASS' || server?.find(s => s.product === row.product)?.observedFunctionality.state === 'PASS') return row;
    return { ...row, observedFunctionality: { ...row.observedFunctionality, state: 'PENDING', label: OBSERVED_LABEL.PENDING } };
  });
}
