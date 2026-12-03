/**
 * Circuito completo: Detección → Clasificación → Política → Reclamo CAS → Diagnóstico → Corrección aislada →
 * Pruebas → Revisión independiente → PR borrador → Notificación. Merge y revalidación quedan fuera (humano / AQL).
 * Cada paso deja evidencia; los resultados del adaptador STUB se etiquetan como tales.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { applyDecision, classify, type LoadedPolicy } from "./policy";
import { claimDossier, casUpdate, releaseClaim, type CasDoc, type Claim, type CorrectorState } from "./store";
import { reserve, settle, type BudgetConfig, type CostLedger } from "./cost-guard";
import { Supervisor } from "./supervisor";
import { ControlledTools } from "./tools";
import { review } from "./reviewer";
import { upsertDossier } from "./detect";
import type { ModelAdapter } from "./model-adapter";
import type { DraftForge, OwnerNotifier, DraftPr } from "./forge";
import type { Identity } from "./identities";
import { StopError, type Signal } from "./types";

export type Evidence = { step: string; ok: boolean; at: string; detail: Record<string, unknown> };
export type PipelineDeps = {
  workdir: string; baseRef: string; baseSha: string; runId: string;
  policy: LoadedPolicy | null; budget: BudgetConfig;
  state: CasDoc<CorrectorState>; ledger: CasDoc<CostLedger>;
  adapter: ModelAdapter; forge: DraftForge; notifier: OwnerNotifier;
  corrector: Identity; reviewer: Identity;
  now: () => number; stopRequested: () => boolean; currentBaseSha: () => string;
  foreignClaims: { aqlDefectId?: string; files?: string[] }[]; allowedHosts: string[]; isolatedTest?: boolean;
};
export type PipelineResult = { outcome: "PR_DRAFT_NOTIFIED" | "BLOCKED" | "STOPPED" | "NO_CHANGE"; dossierId: string | null; code: string | null; pr: DraftPr | null; evidence: Evidence[]; supervisorLog: Supervisor["log"]; modelLabel: string };

const git = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/** Ejecuta un comando de prueba de la política SIN shell y sin secretos en el entorno. */
export function runPolicyTest(cmd: string, cwd: string, timeoutMs: number): boolean {
  const [bin, ...args] = cmd.split(" ");
  if (bin !== "node") return false;
  try { execFileSync(process.execPath, args, { cwd, stdio: "ignore", timeout: timeoutMs, env: { PATH: process.env.PATH ?? "", NODE_ENV: "test", HOME: process.env.HOME ?? "/tmp" } }); return true; }
  catch { return false; }
}

export async function runCorrection(signal: Signal, d: PipelineDeps): Promise<PipelineResult> {
  const ev: Evidence[] = []; const at = () => new Date(d.now()).toISOString();
  const push = (step: string, ok: boolean, detail: Record<string, unknown> = {}) => ev.push({ step, ok, at: at(), detail });
  let dossierId: string | null = null; let claim: Claim | null = null; let sup: Supervisor | null = null; let resId: string | null = null;
  const result = (outcome: PipelineResult["outcome"], code: string | null, pr: DraftPr | null = null): PipelineResult =>
    ({ outcome, dossierId, code, pr, evidence: ev, supervisorLog: sup?.log ?? [], modelLabel: d.adapter.label });
  try {
    // 1-2. Detección y expediente (dedupe por fingerprint, CAS).
    const { dossier, created } = await casUpdate(d.state, s => { const r = upsertDossier(s.dossiers, signal); if (r.created) s.dossiers.push(r.dossier); return r; });
    dossierId = dossier.id; push("detect+dossier", true, { dossierId, created, fingerprint: dossier.fingerprint, origin: dossier.origin, affectedSha: dossier.affectedSha });
    if (!created) return result("BLOCKED", "DUPLICATE_DOSSIER");
    // 3. Política leída del BASE_SHA (inmutable en la ejecución).
    const dec = classify(dossier, d.policy);
    await casUpdate(d.state, s => { const x = s.dossiers.find(y => y.id === dossierId)!; applyDecision(x, dec); });
    push("policy", dec.tier === "GREEN", { tier: dec.tier, reason: dec.reason, policySha256: d.policy?.sha256 ?? null, baseSha: d.baseSha });
    if (dec.tier !== "GREEN") return result("BLOCKED", dec.reason);
    const cat = dec.category;
    // 4. Reclamo CAS.
    claim = await casUpdate(d.state, s => claimDossier(s, dossierId!, d.corrector.login, d.runId, d.baseSha, at(), cat.maxMinutes, d.foreignClaims));
    push("cas-claim", true, { expiresAt: claim.expiresAt });
    const fresh = (await d.state.read()).value.dossiers.find(x => x.id === dossierId)!;
    // 5. Supervisor + presupuesto.
    const res = await casUpdate(d.ledger, l => reserve(l, d.budget, d.adapter.request(fresh), dossierId!, d.runId, at()));
    resId = res.id; push("cost-reserve", true, { mode: res.mode, model: res.model, maxUsd: res.maxUsd });
    const openIds = async () => (await d.ledger.read()).value.reservations.filter(r => r.state === "OPEN").map(r => r.id);
    let open = await openIds();
    sup = new Supervisor({ runId: d.runId, baseSha: d.baseSha, policy: d.policy, dossier: fresh, claim, corrector: d.corrector, startedAt: d.now(), now: d.now,
      stopRequested: d.stopRequested, currentBaseSha: d.currentBaseSha, foreignReservedFiles: d.foreignClaims.flatMap(f => f.files ?? []), allowedHosts: d.allowedHosts,
      openReservationIds: () => open, isolatedTest: d.isolatedTest });
    const tools = new ControlledTools(d.workdir, sup);
    const before = new Map(cat.allow.map(p => [p, readFileSync(join(d.workdir, p), "utf8")]));
    // 6. Diagnóstico + reparación (modelo o STUB) con herramientas controladas.
    const m = await d.adapter.run({ dossier: fresh, tools, sup, reservationId: resId });
    await casUpdate(d.ledger, l => settle(l, resId!, m.actualUsd)); open = await openIds();
    push("diagnosis+fix", m.edited.length > 0, { label: m.label, model: m.model, diagnosis: m.diagnosis, edited: m.edited, actualUsd: m.actualUsd });
    if (!m.edited.length) { await casUpdate(d.state, s => releaseClaim(s, claim!.token, at(), "BLOCKED", "NO_CHANGE")); return result("NO_CHANGE", m.diagnosis); }
    // 7. Pruebas obligatorias de la política.
    const tests = cat.tests.map(cmd => { sup!.guard({ kind: "test", cmd }); return { cmd, ok: runPolicyTest(cmd, d.workdir, 5 * 60_000) }; });
    push("tests", tests.every(t => t.ok), { tests });
    // 8. Revisión independiente (solo lectura).
    sup.guard({ kind: "approve", reviewer: d.reviewer });
    const changes = m.edited.map(p => ({ path: p, before: before.get(p) ?? "", after: readFileSync(join(d.workdir, p), "utf8") }));
    const verdict = review({ category: cat, changes, tests, reviewer: d.reviewer });
    push("independent-review", verdict.approved, { reviewer: verdict.reviewer, findings: verdict.findings });
    if (!verdict.approved) { await casUpdate(d.state, s => releaseClaim(s, claim!.token, at(), "BLOCKED", `REVIEW:${verdict.findings.join(",")}`)); return result("BLOCKED", "REVIEW_REJECTED"); }
    // 9. PR en borrador (rama corrector/<id>), sin merge.
    const branch = `corrector/${dossierId}`;
    sup.guard({ kind: "publish", branch, draft: true, reviewApproved: verdict.approved });
    git(d.workdir, "switch", "-c", branch);
    for (const p of m.edited) git(d.workdir, "add", "--", p);
    git(d.workdir, "-c", "user.name=atomivid-corrector[bot]", "-c", "user.email=atomivid-corrector@users.noreply.github.com", "commit", "-m", `fix(corrector): ${dossierId} [${m.label}]`);
    const body = [`Expediente ${dossierId} (${fresh.origin}, ${fresh.severity}) — categoría ${cat.id}.`, `Evidencia: ${fresh.evidence[0].url}`, `Diagnóstico [${m.label}]: ${m.diagnosis}`,
      `Pruebas: ${tests.map(t => `${t.ok ? "PASS" : "FAIL"} ${t.cmd}`).join("; ")}`, `Revisión independiente: ${verdict.reviewer} aprobada.`, "BORRADOR: requiere merge humano de @hanzmo16-png. El corrector no fusiona ni despliega."].join("\n");
    const pr = await d.forge.openDraft({ workdir: d.workdir, branch, base: d.baseRef, title: `[corrector] ${dossierId}: ${cat.id}`, body });
    push("draft-pr", pr.draft === true, { url: pr.url, branch, forge: pr.forge, head: git(d.workdir, "rev-parse", "HEAD") });
    // 10. Notificación al propietario.
    const n = await d.notifier.notify({ dossierId, prUrl: pr.url, summary: `${cat.id}: ${m.diagnosis}` });
    push("owner-notification", true, n);
    await casUpdate(d.state, s => releaseClaim(s, claim!.token, at(), "NOTIFIED", "AWAITING_OWNER_MERGE"));
    return result("PR_DRAFT_NOTIFIED", null, pr);
  } catch (e) {
    const code = e instanceof StopError ? e.code : (e as Error).message.split(":").slice(0, 2).join(":");
    push("STOP", false, { code });
    if (resId) await casUpdate(d.ledger, l => { const r = l.reservations.find(x => x.id === resId); if (r?.state === "OPEN") settle(l, resId!, d.adapter.label === "DETERMINISTIC_STUB" ? 0 : null); }).catch(() => {});
    if (claim) await casUpdate(d.state, s => releaseClaim(s, claim!.token, at(), "STOPPED", code)).catch(() => {});
    return result(e instanceof StopError ? "STOPPED" : "BLOCKED", code);
  }
}
