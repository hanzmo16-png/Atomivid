/**
 * CLI del vigilante de fallas de clientes (workflow `customer-failure-watcher.yml`). Dos subcomandos en JOBS distintos:
 *
 *   scan   SOLO la llave de Supabase, SIN permisos de GitHub. Llama ÚNICAMENTE a la función de solo lectura
 *          `watcher_customer_failures` y escribe las filas ya validadas (metadatos técnicos) → failures.json
 *   alert  SOLO el GITHUB_TOKEN (issues: write, actions: write), SIN llave de Supabase. Deduplica contra los issues
 *          `falla-cliente`, abre un issue por falla nueva (GitHub avisa a Hans por correo/app) y, si está permitido,
 *          envía UNA falla elegible al Corrector 2.0 (workflow_dispatch source=customer-job). Nunca une ni despliega.
 */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import {
  correctorEligible, existingKeys, failureRef, issueBody, issueTitle, overflowBody, parseRows, parseScanFile, planAlerts, sinceIso,
  DEFAULT_WINDOW_HOURS, MAX_CORRECTOR_DISPATCH_PER_RUN, OWNER_LOGIN, WATCH_LABEL, type CorrectorNote, type Failure,
} from "./watch";

export const RPC_NAME = "watcher_customer_failures";
export const CORRECTOR_WORKFLOW = "corrector-v2.yml";
export const DEFAULT_BRANCH = "claude/atomivid-mvp-setup-0079jv";

const need = (k: string) => { const v = process.env[k]; if (!v) throw new Error(`MISSING_${k}`); return v; };

/** Solo un proyecto de Supabase por HTTPS: nunca otra URL (la llave no debe viajar a otro host). */
export function rpcUrl(supabaseUrl: string): string {
  const u = new URL(supabaseUrl);
  if (u.protocol !== "https:" || !/^[a-z0-9]{20}\.supabase\.co$/.test(u.hostname)) throw new Error("WATCH_SUPABASE_URL_INVALID");
  return `https://${u.hostname}/rest/v1/rpc/${RPC_NAME}`;
}

export async function scan(i: { supabaseUrl: string; key: string; nowMs: number; windowHours?: number; fetcher?: typeof fetch }): Promise<Failure[]> {
  const f = i.fetcher ?? fetch;
  const r = await f(rpcUrl(i.supabaseUrl), {
    method: "POST",
    headers: { apikey: i.key, authorization: `Bearer ${i.key}`, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ p_since: sinceIso(i.nowMs, i.windowHours ?? DEFAULT_WINDOW_HOURS), p_limit: 100 }),
  });
  // Solo el código HTTP: el cuerpo de un error podría traer datos que no deben llegar al log público.
  if (!r.ok) throw new Error(`WATCH_RPC_HTTP_${r.status}`);
  return parseRows(await r.json());
}

type Gh = (path: string, init?: RequestInit) => Promise<Response>;
export function githubClient(repo: string, token: string, fetcher: typeof fetch = fetch): Gh {
  if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(repo)) throw new Error("WATCH_REPO_INVALID");
  return (path, init = {}) => fetcher(`https://api.github.com/repos/${repo}${path}`, {
    ...init, headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", ...(init.headers ?? {}) },
  });
}

async function ok(r: Promise<Response>, what: string): Promise<Response> {
  const res = await r; if (!res.ok) throw new Error(`WATCH_GITHUB_${res.status}:${what}`); return res;
}

/** Cuerpos de los issues `falla-cliente` recientes (abiertos y cerrados). Si no se pueden leer, se aborta: mejor no avisar que avisar doble. */
export async function alreadyAlerted(gh: Gh, nowMs: number, windowHours = DEFAULT_WINDOW_HOURS): Promise<Set<string>> {
  const since = new Date(nowMs - (windowHours + 24 * 7) * 3_600_000).toISOString();
  const bodies: string[] = [];
  for (let page = 1; page <= 5; page++) {
    const res = await ok(gh(`/issues?labels=${encodeURIComponent(WATCH_LABEL)}&state=all&since=${encodeURIComponent(since)}&per_page=100&page=${page}`), "list");
    const items = await res.json() as { body?: string | null; pull_request?: unknown }[];
    bodies.push(...items.filter(x => !x.pull_request).map(x => x.body ?? ""));
    if (items.length < 100) break;
  }
  return existingKeys(bodies);
}

export async function ensureLabel(gh: Gh): Promise<void> {
  const r = await gh(`/labels/${encodeURIComponent(WATCH_LABEL)}`);
  if (r.ok) return;
  if (r.status !== 404) throw new Error(`WATCH_GITHUB_${r.status}:label`);
  const c = await gh("/labels", { method: "POST", body: JSON.stringify({ name: WATCH_LABEL, color: "d73a4a", description: "Falla de un cliente detectada por el vigilante" }) });
  if (!c.ok && c.status !== 422) throw new Error(`WATCH_GITHUB_${c.status}:label-create`); // 422 = ya existe (carrera)
}

export type AlertResult = { opened: { number: number; note: CorrectorNote }[]; overflowIssue: number | null; skipped: number; dispatched: number };

export async function alert(i: { gh: Gh; failures: Failure[]; nowMs: number; runUrl: string; correctorEnabled: boolean; windowHours?: number }): Promise<AlertResult> {
  const seen = await alreadyAlerted(i.gh, i.nowMs, i.windowHours);
  const { toOpen, overflow } = planAlerts(i.failures, seen);
  const result: AlertResult = { opened: [], overflowIssue: null, skipped: i.failures.length - toOpen.length - overflow.length, dispatched: 0 };
  if (!toOpen.length && !overflow.length) return result;
  await ensureLabel(i.gh);
  for (const f of toOpen) {
    let note: CorrectorNote = !correctorEligible(f) ? "not-eligible" : !i.correctorEnabled ? "disabled" : result.dispatched >= MAX_CORRECTOR_DISPATCH_PER_RUN ? "limit" : "dispatched";
    const created = await (await ok(i.gh("/issues", { method: "POST", body: JSON.stringify({ title: issueTitle(f), body: issueBody(f, note, i.runUrl), labels: [WATCH_LABEL], assignees: [OWNER_LOGIN] }) }), "issue-create")).json() as { number: number };
    if (note === "dispatched") {
      const d = await i.gh(`/actions/workflows/${CORRECTOR_WORKFLOW}/dispatches`, { method: "POST", body: JSON.stringify({ ref: DEFAULT_BRANCH, inputs: { source: "customer-job", failure_ref: failureRef(f), issue_number: String(created.number) } }) });
      if (d.ok) result.dispatched++;
      else {
        note = "error";
        await i.gh(`/issues/${created.number}/comments`, { method: "POST", body: JSON.stringify({ body: `No se pudo enviar al Corrector 2.0 (HTTP ${d.status}). El aviso sigue válido; revisa el run: ${i.runUrl}` }) });
      }
    }
    result.opened.push({ number: created.number, note });
  }
  if (overflow.length) {
    const c = await (await ok(i.gh("/issues", { method: "POST", body: JSON.stringify({ title: `Fallas de clientes: ${overflow.length} más en una sola revisión`, body: overflowBody(overflow, i.runUrl), labels: [WATCH_LABEL], assignees: [OWNER_LOGIN] }) }), "issue-overflow")).json() as { number: number };
    result.overflowIssue = c.number;
  }
  return result;
}

function summary(lines: string[]) { if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join("\n") + "\n"); }

async function main() {
  const cmd = process.argv[2];
  if (process.env.CUSTOMER_WATCHER_ENABLED !== "true") { console.log("vigilante apagado (CUSTOMER_WATCHER_ENABLED != true)"); return; }
  const windowHours = Number(process.env.CUSTOMER_WATCHER_WINDOW_HOURS || DEFAULT_WINDOW_HOURS);
  if (cmd === "scan") {
    const failures = await scan({ supabaseUrl: need("SUPABASE_URL"), key: need("SUPABASE_SERVICE_ROLE_KEY"), nowMs: Date.now(), windowHours });
    writeFileSync("failures.json", JSON.stringify(failures) + "\n");
    console.log(`scan: ${failures.length} fallas en la ventana de ${windowHours} h`);
    summary([`### Vigilante: ${failures.length} fallas de clientes en las últimas ${windowHours} h (antes de deduplicar)`]);
  } else if (cmd === "alert") {
    const raw = JSON.parse(readFileSync("failures.json", "utf8")) as unknown;
    const failures = parseScanFile(raw);
    console.log(`alert: archivo de scan con ${Array.isArray(raw) ? raw.length : "?"} entradas → ${failures.length} fallas válidas`);
    const gh = githubClient(need("GITHUB_REPOSITORY"), need("GITHUB_TOKEN"));
    const runUrl = `https://github.com/${need("GITHUB_REPOSITORY")}/actions/runs/${need("GITHUB_RUN_ID")}`;
    const r = await alert({ gh, failures, nowMs: Date.now(), runUrl, correctorEnabled: process.env.CUSTOMER_WATCHER_CORRECTOR === "true", windowHours });
    console.log(`alert: ${r.opened.length} avisos nuevos, ${r.skipped} ya avisadas, overflow=${r.overflowIssue ?? "-"}, corrector=${r.dispatched}`);
    summary([`### Vigilante: ${r.opened.length} avisos nuevos · ${r.skipped} ya avisadas · enviados al corrector: ${r.dispatched}`, ...r.opened.map(o => `- #${o.number} (${o.note})`)]);
  } else throw new Error(`WATCH_UNKNOWN_COMMAND:${cmd}`);
}

if (process.argv[1] && /customer-watcher\/cli\.ts$/.test(process.argv[1])) main().catch(e => { console.error(`::error::${(e as Error).message}`); process.exit(1); });
