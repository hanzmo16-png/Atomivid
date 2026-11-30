/**
 * Canal de acreditación aislada (orden t988u punto C, #320).
 * Convierte evidencia JSONL producida por scripts/mystery-shopper/isolated/** en estados de control.
 * Reglas: solo el SHA exacto desplegado, solo entorno aislado, evidencia fresca y completa.
 * Lo que no se acredita queda BLOCKED con motivo; nunca SKIP.
 */
export const ISOLATED_CHECKS = {
  "registration-confirmation": ["mailDelivered", "emailConfirmed", "loginBeforeConfirmRejected", "codeReplayRejected", "linkSingleUse", "loginAfterConfirm"],
  "checkout-test": ["sessionUrlReturned", "invalidParamsRejected", "noRowBeforePayment"],
  "subscription-mutation": ["invalidSignatureRejected", "activated", "cancelAtPeriodEnd", "canceled", "lateActiveReplayIgnored", "replacementSurvivesLateCancel", "rlsOwnOnly"],
  "job-recovery": ["interruptionInjected", "slotHeldAfterInterruption", "noSteal", "foreignTokenRejected", "liveJobNotResumable", "tokenMustBeCleared", "casRequeueOnce", "newWorkerClaims", "staleWorkerFinishRejected", "singleResult", "slotReleased"],
  // GoTrue + recovery.ts primitives only; the app's forgot/reset actions and /auth/callback are NOT exercised.
  "auth-recovery-primitives": ["mailDelivered", "recoveryLinkType", "proofBoundToRecoverySession", "plainSessionRejected", "tamperedProofRejected", "expiredProofRejected", "passwordPolicyEnforced", "passwordChanged", "linkSingleUse", "codeReplayRejected", "otherSessionsRevoked", "oldPasswordRejected", "newPasswordAccepted", "noAccountEnumeration"],
  // Real Next app (dev server) + Server Actions + cookies against local GoTrue; not a production build or Secure cookies.
  "auth-recovery-app": ["realNextHttp", "realServerActions", "localGoTrue", "cooldown", "callback", "proofCookie", "tamperedProofDenied", "actionRechecksProof", "confirmationEnforced", "cookiesCleared", "passwordChanged", "otherSessionRevoked", "reusedLinkDenied"],
  "auth-recovery-app-fallback": ["globalFailureInjected", "localCookiesCleared", "cookiesCleared", "passwordChanged", "warningDisplayed"],
  "logout-action": ["revokedCurrent", "otherSessionRefreshed", "otherSessionUserVerified", "negativeControlGlobalRevokedOthers"],
  // The QA account is not an admin: production can only show the gate denies it; the admin path is proven in isolation.
  "admin-api-readback": ["adminReadable", "noStore", "nonAdminDenied", "controlDeniedForNonAdmin", "queueUntouchedOnDenial", "unconfirmedDenied", "anonymousDenied", "deniedBodyExact", "pageGate"],
  "admin-panel-390": ["realPanel", "clientFetch", "realAdminResponse", "compiledAppCss", "utilityCss", "heading", "operationalState", "noAlert", "noHorizontalOverflow", "deniedShowsAlert", "pageGate"],
  "admin-panel-1440": ["realPanel", "clientFetch", "realAdminResponse", "compiledAppCss", "utilityCss", "heading", "operationalState", "noAlert", "noHorizontalOverflow", "deniedShowsAlert", "pageGate"],
} as const satisfies Record<string, readonly string[]>;
export type IsolatedCheckId = keyof typeof ISOLATED_CHECKS;
export interface AccreditationResult { id: IsolatedCheckId; state: "PASS" | "BLOCKED"; detail: string }

const SHA = /^[a-f0-9]{40}$/;
export function accreditIsolated(jsonl: string, opts: { deployedSha: string; now: number; maxAgeMs?: number; checks?: IsolatedCheckId[] }): AccreditationResult[] {
  const ids = opts.checks ?? (Object.keys(ISOLATED_CHECKS) as IsolatedCheckId[]);
  const maxAge = opts.maxAgeMs ?? 7 * 86_400_000;
  if (!SHA.test(opts.deployedSha)) return ids.map(id => ({ id, state: "BLOCKED", detail: "DEPLOYED_SHA_UNKNOWN" }));
  const rows: Record<string, unknown>[] = [];
  for (const line of jsonl.split("\n")) { if (!line.trim()) continue; try { const v = JSON.parse(line); if (v && typeof v === "object" && !Array.isArray(v)) rows.push(v); } catch { /* línea corrupta: se ignora; el control queda sin evidencia */ } }
  return ids.map(id => {
    const mine = rows.filter(r => r.checkId === id);
    if (!mine.length) return { id, state: "BLOCKED" as const, detail: "NO_ISOLATED_EVIDENCE" };
    const pinned = mine.filter(r => r.sourceSha === opts.deployedSha);
    if (!pinned.length) return { id, state: "BLOCKED" as const, detail: "EVIDENCE_NOT_FOR_DEPLOYED_SHA" };
    const ok = pinned.filter(r => r.environment === "isolated-local" && r.state === "PASS");
    if (!ok.length) return { id, state: "BLOCKED" as const, detail: "EVIDENCE_NOT_ISOLATED_PASS" };
    const fresh = ok.filter(r => { const t = Date.parse(String(r.at)); return Number.isFinite(t) && t <= opts.now + 60_000 && opts.now - t <= maxAge; });
    if (!fresh.length) return { id, state: "BLOCKED" as const, detail: "EVIDENCE_STALE_OR_FUTURE" };
    const complete = fresh.filter(r => { const f = r.facts as Record<string, unknown> | undefined; return !!f && ISOLATED_CHECKS[id].every(k => f[k] === true) && f.liveKeys !== true; });
    if (!complete.length) return { id, state: "BLOCKED" as const, detail: "EVIDENCE_INCOMPLETE" };
    return { id, state: "PASS" as const, detail: `ISOLATED_ACCEPTANCE sha=${opts.deployedSha.slice(0, 12)} at=${String(complete[complete.length - 1].at)}` };
  });
}
