/**
 * CLI del vigilante de fallas de clientes (workflow `customer-failure-watcher.yml`). Dos subcomandos en JOBS distintos:
 *
 *   scan   SOLO la llave de Supabase, SIN permisos de GitHub. Llama ÚNICAMENTE a la función de solo lectura
 *          `watcher_customer_failures` y escribe las filas ya validadas (metadatos técnicos) → failures.json
 *   alert  SOLO el GITHUB_TOKEN (issues: write, actions: write), SIN llave de Supabase. Deduplica contra los issues
 *          `falla-cliente`, abre un issue por falla nueva (GitHub avisa a Hans por correo/app) y, si está permitido,
 *          envía UNA falla elegible al Corrector 2.0 (workflow_dispatch source=customer-job). Nunca une ni despliega.
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { parseWhatsAppConfig, quietModeFromEnv } from "./notify/config";
import { collectExtraIncidents, customerIncidents, parseSupplyAlerts, scanSupplyAlerts } from "./notify/sources";
import { fallbackComment, fallbackMarker, notifyIncidents, parseFallbackFile, type FallbackEntry } from "./notify/notifier";
import { idempotencyKeyFor, SupabaseRpcStore } from "./notify/store";
import type { Incident } from "./notify/templates";
import {
  correctorEligible, dedupeKey, existingKeys, failureRef, issueBody, issueTitle, overflowBody, parseRows, parseScanFile, planAlerts, sinceIso,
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

/**
 * Cuentas que no son clientes (además de las QA que la función ya excluye por dominio): CUSTOMER_WATCHER_EXCLUDE_USER_IDS,
 * uuids separados por comas. Lo que no es un uuid se descarta (nunca se manda texto libre a la base).
 */
export function excludeUsers(raw: string | undefined): string[] {
  return String(raw ?? "").split(",").map((x) => x.trim().toLowerCase()).filter((x) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x)).slice(0, 50);
}

export async function scan(i: { supabaseUrl: string; key: string; nowMs: number; windowHours?: number; fetcher?: typeof fetch; excludeUsers?: string }): Promise<Failure[]> {
  const f = i.fetcher ?? fetch;
  const r = await f(rpcUrl(i.supabaseUrl), {
    method: "POST",
    headers: { apikey: i.key, authorization: `Bearer ${i.key}`, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ p_since: sinceIso(i.nowMs, i.windowHours ?? DEFAULT_WINDOW_HOURS), p_limit: 100, p_exclude_users: excludeUsers(i.excludeUsers) }),
  });
  // Solo el código HTTP: el cuerpo de un error podría traer datos que no deben llegar al log público.
  if (!r.ok) throw new Error(`WATCH_RPC_HTTP_${r.status}`);
  return parseRows(await r.json());
}

export type Gh = (path: string, init?: RequestInit) => Promise<Response>;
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

export type AlertResult = { opened: { number: number; note: CorrectorNote; failure: Failure }[]; overflowIssue: number | null; overflowCount: number; skipped: number; dispatched: number };

export async function alert(i: { gh: Gh; failures: Failure[]; nowMs: number; runUrl: string; correctorEnabled: boolean; windowHours?: number;
  /** WhatsApp es el canal principal: issues sin asignar ni mencionar (sin correo automático de GitHub). */
  quiet?: boolean }): Promise<AlertResult> {
  const assignees = i.quiet ? [] : [OWNER_LOGIN];
  const seen = await alreadyAlerted(i.gh, i.nowMs, i.windowHours);
  const { toOpen, overflow } = planAlerts(i.failures, seen);
  const result: AlertResult = { opened: [], overflowIssue: null, overflowCount: overflow.length, skipped: i.failures.length - toOpen.length - overflow.length, dispatched: 0 };
  if (!toOpen.length && !overflow.length) return result;
  await ensureLabel(i.gh);
  for (const f of toOpen) {
    let note: CorrectorNote = !correctorEligible(f) ? "not-eligible" : !i.correctorEnabled ? "disabled" : result.dispatched >= MAX_CORRECTOR_DISPATCH_PER_RUN ? "limit" : "dispatched";
    const created = await (await ok(i.gh("/issues", { method: "POST", body: JSON.stringify({ title: issueTitle(f), body: issueBody(f, note, i.runUrl, { quiet: i.quiet }), labels: [WATCH_LABEL], assignees }) }), "issue-create")).json() as { number: number };
    if (note === "dispatched") {
      const d = await i.gh(`/actions/workflows/${CORRECTOR_WORKFLOW}/dispatches`, { method: "POST", body: JSON.stringify({ ref: DEFAULT_BRANCH, inputs: { source: "customer-job", failure_ref: failureRef(f), issue_number: String(created.number) } }) });
      if (d.ok) result.dispatched++;
      else {
        note = "error";
        await i.gh(`/issues/${created.number}/comments`, { method: "POST", body: JSON.stringify({ body: `No se pudo enviar al Corrector 2.0 (HTTP ${d.status}). El aviso sigue válido; revisa el run: ${i.runUrl}` }) });
      }
    }
    result.opened.push({ number: created.number, note, failure: f });
  }
  if (overflow.length) {
    const c = await (await ok(i.gh("/issues", { method: "POST", body: JSON.stringify({ title: `Fallas de clientes: ${overflow.length} más en una sola revisión`, body: overflowBody(overflow, i.runUrl, { quiet: i.quiet }), labels: [WATCH_LABEL], assignees }) }), "issue-overflow")).json() as { number: number };
    result.overflowIssue = c.number;
  }
  return result;
}

export type IncidentsFile = { version: "watcher-incidents/1"; quiet: boolean; incidents: Incident[] };
const INCIDENT_KEY = /^[a-f0-9]{24}$/;
export function parseIncidentsFile(x: unknown): IncidentsFile {
  const f = x as IncidentsFile;
  if (!f || f.version !== "watcher-incidents/1" || typeof f.quiet !== "boolean" || !Array.isArray(f.incidents)) throw new Error("WATCH_INCIDENTS_FILE_INVALID");
  for (const [n, i] of f.incidents.entries()) if (!i || !INCIDENT_KEY.test(i.key) || !i.ref || !Number.isInteger(i.ref.number) || !["issue", "pull"].includes(i.ref.type)) throw new Error(`WATCH_INCIDENTS_FILE_INVALID:${n}`);
  return f;
}

/** Páginas de comentarios revisadas por issue antes de publicar (100 por página). */
export const FALLBACK_SCAN_PAGES = 10;

/** ¿Ya existe en el issue/PR un comentario con el marcador de este respaldo? Si no se puede leer, se aborta. */
export async function fallbackAlreadyPosted(gh: Gh, f: FallbackEntry): Promise<boolean> {
  const marker = fallbackMarker(f.idempotencyKey);
  for (let page = 1; page <= FALLBACK_SCAN_PAGES; page++) {
    const res = await ok(gh(`/issues/${f.ref.number}/comments?per_page=100&page=${page}`), "fallback-comments");
    const items = await res.json() as { body?: string | null }[];
    if (items.some(c => (c.body ?? "").includes(marker))) return true;
    if (items.length < 100) return false;
  }
  throw new Error("WATCH_FALLBACK_TOO_MANY_COMMENTS"); // no se pudo comprobar: mejor no publicar que publicar doble
}

/**
 * Job `fallback` (solo GITHUB_TOKEN): la mención en un comentario hace que GitHub mande el correo de respaldo.
 * Idempotente (Codex #429 F2): cada comentario lleva el marcador oculto de la idempotency_key de la fila email; antes de
 * publicar se busca el marcador en el issue/PR. Re-ejecutar el job, la re-entrega de pendientes o el respaldo completo
 * (notify caído; misma clave determinista) nunca publican dos veces. Las corridas están serializadas (concurrency).
 */
export async function postFallbacksDetailed(gh: Gh, entries: FallbackEntry[]): Promise<{ posted: number; confirmed: string[] }> {
  let posted = 0;
  const confirmed: string[] = [];
  for (const f of entries) {
    if (confirmed.includes(f.idempotencyKey)) continue;
    if (!(await fallbackAlreadyPosted(gh, f))) {
      await ok(gh(`/issues/${f.ref.number}/comments`, { method: "POST", body: JSON.stringify({ body: `${fallbackComment(f, OWNER_LOGIN)}\n\n${fallbackMarker(f.idempotencyKey)}` }) }), "fallback-comment");
      posted++;
    }
    confirmed.push(f.idempotencyKey); // publicado ahora o ya estaba: el job fallback-confirm lo marca 'posted' en la BD
  }
  return { posted, confirmed };
}
export async function postFallbacks(gh: Gh, entries: FallbackEntry[]): Promise<number> { return (await postFallbacksDetailed(gh, entries)).posted; }

/** fallback-posted.json: solo claves `atv-…` (sin datos de clientes). */
export function parsePostedFile(x: unknown): string[] {
  if (!Array.isArray(x) || x.length > 1000 || x.some(k => typeof k !== "string" || !/^atv-[a-f0-9]{24}$/.test(k))) throw new Error("WA_POSTED_FILE_INVALID");
  return x as string[];
}

/** Si el job `notify` no terminó, nadie sabe qué salió por WhatsApp: se avisa por correo de lo NUEVO de esta revisión
 * (los issues recién abiertos). Lo recurrente (PRs, cierres) no se repite: el run en rojo ya manda su propio correo. */
export function fullFallback(f: IncidentsFile): FallbackEntry[] {
  if (!f.quiet) return [];
  return f.incidents.filter(i => ["customer_failure", "critical_balance", "abnormal_spend"].includes(i.kind))
    .map(i => ({ incidentKey: i.key, kind: i.kind, ref: i.ref, reason: "notify_failed" as const, idempotencyKey: idempotencyKeyFor(i.key, "email", i.kind) }));
}

function summary(lines: string[]) { if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join("\n") + "\n"); }

async function main() {
  const cmd = process.argv[2];
  if (process.env.CUSTOMER_WATCHER_ENABLED !== "true") { console.log("vigilante apagado (CUSTOMER_WATCHER_ENABLED != true)"); return; }
  const windowHours = Number(process.env.CUSTOMER_WATCHER_WINDOW_HOURS || DEFAULT_WINDOW_HOURS);
  if (cmd === "scan") {
    const failures = await scan({ supabaseUrl: need("SUPABASE_URL"), key: need("SUPABASE_SERVICE_ROLE_KEY"), nowMs: Date.now(), windowHours, excludeUsers: process.env.CUSTOMER_WATCHER_EXCLUDE_USER_IDS });
    writeFileSync("failures.json", JSON.stringify(failures) + "\n");
    // Saldo crítico (Resource Sentinel) solo cuando WhatsApp está encendido; apagado = comportamiento previo.
    const supply = process.env.WHATSAPP_ALERTS_ENABLED === "true" ? await scanSupplyAlerts({ supabaseUrl: need("SUPABASE_URL"), key: need("SUPABASE_SERVICE_ROLE_KEY"), nowMs: Date.now() }) : [];
    writeFileSync("supply.json", JSON.stringify(supply) + "\n");
    console.log(`scan: ${failures.length} fallas en la ventana de ${windowHours} h`);
    summary([`### Vigilante: ${failures.length} fallas de clientes en las últimas ${windowHours} h (antes de deduplicar)`]);
  } else if (cmd === "alert") {
    const raw = JSON.parse(readFileSync("failures.json", "utf8")) as unknown;
    const failures = parseScanFile(raw);
    console.log(`alert: archivo de scan con ${Array.isArray(raw) ? raw.length : "?"} entradas → ${failures.length} fallas válidas`);
    const gh = githubClient(need("GITHUB_REPOSITORY"), need("GITHUB_TOKEN"));
    const runUrl = `https://github.com/${need("GITHUB_REPOSITORY")}/actions/runs/${need("GITHUB_RUN_ID")}`;
    const quiet = quietModeFromEnv(process.env);
    const r = await alert({ gh, failures, nowMs: Date.now(), runUrl, correctorEnabled: process.env.CUSTOMER_WATCHER_CORRECTOR === "true", windowHours, quiet });
    if (process.env.WHATSAPP_ALERTS_ENABLED === "true") {
      const supply = existsSync("supply.json") ? parseSupplyAlerts(JSON.parse(readFileSync("supply.json", "utf8"))) : [];
      // Primero se guardan las fallas de clientes ya abiertas: si las fuentes extra fallan, el job `fallback` igual
      // puede avisar por correo de esos issues silenciosos.
      const write = (incidents: Incident[]) => writeFileSync("incidents.json", JSON.stringify({ version: "watcher-incidents/1", quiet, incidents } satisfies IncidentsFile) + "\n");
      const customers = customerIncidents(r, dedupeKey);
      write(customers);
      const incidents = [...customers, ...await collectExtraIncidents({ gh, nowMs: Date.now(), runUrl, supply, quiet })];
      write(incidents);
      console.log(`alert: modo ${quiet ? "silencioso (WhatsApp principal)" : "con correo de GitHub"} · ${incidents.length} incidentes para notify`);
    }
    console.log(`alert: ${r.opened.length} avisos nuevos, ${r.skipped} ya avisadas, overflow=${r.overflowIssue ?? "-"}, corrector=${r.dispatched}`);
    summary([`### Vigilante: ${r.opened.length} avisos nuevos · ${r.skipped} ya avisadas · enviados al corrector: ${r.dispatched}`, ...r.opened.map(o => `- #${o.number} (${o.note})`)]);
  } else if (cmd === "notify") {
    if (process.env.WHATSAPP_ALERTS_ENABLED !== "true") { console.log("notify: WhatsApp apagado (WHATSAPP_ALERTS_ENABLED != true)"); writeFileSync("fallback.json", "[]\n"); return; }
    const file = existsSync("incidents.json") ? parseIncidentsFile(JSON.parse(readFileSync("incidents.json", "utf8"))) : { version: "watcher-incidents/1" as const, quiet: true, incidents: [] };
    const cfg = parseWhatsAppConfig(process.env);
    const store = new SupabaseRpcStore(need("SUPABASE_URL"), need("SUPABASE_SERVICE_ROLE_KEY"));
    const r = await notifyIncidents({ cfg, store, incidents: file.incidents, nowMs: Date.now(), githubAlreadyEmailed: !file.quiet });
    writeFileSync("fallback.json", JSON.stringify([...r.fallbacks, ...r.redeliver]) + "\n");
    const line = `notify: ${r.sent} WhatsApp aceptados · ${r.duplicates} ya enviados · ${r.failed} fallidos · ${r.uncertain} inciertos · ${r.fallbacks.length} a correo de respaldo${r.redeliver.length ? ` · ${r.redeliver.length} pendientes re-entregados` : ""}${r.replayed || r.reaped ? ` · bandeja ${r.replayed} · vencidos ${r.reaped}` : ""}${cfg.missing.length ? ` · faltan: ${cfg.missing.join(",")}` : ""}`;
    console.log(line);
    summary([`### Vigilante · WhatsApp`, line, ...r.codes.map(c => `- código: ${c}`)]);
  } else if (cmd === "fallback") {
    const gh = githubClient(need("GITHUB_REPOSITORY"), need("GITHUB_TOKEN"));
    let entries: FallbackEntry[];
    if (process.env.NOTIFY_RESULT === "success" && existsSync("fallback.json")) entries = parseFallbackFile(JSON.parse(readFileSync("fallback.json", "utf8")));
    else entries = existsSync("incidents.json") ? fullFallback(parseIncidentsFile(JSON.parse(readFileSync("incidents.json", "utf8")))) : [];
    const { posted: n, confirmed } = await postFallbacksDetailed(gh, entries);
    writeFileSync("fallback-posted.json", JSON.stringify(confirmed) + "\n");
    console.log(`fallback: ${n} avisos por correo de respaldo · ${confirmed.length - n} ya publicados (notify=${process.env.NOTIFY_RESULT ?? "?"})`);
  } else if (cmd === "confirm-fallback") {
    // Job fallback-confirm (solo Supabase, sin permisos de GitHub): confirmación durable 'queued' → 'posted'.
    if (process.env.WHATSAPP_ALERTS_ENABLED !== "true") { console.log("confirm-fallback: WhatsApp apagado"); return; }
    const keys = existsSync("fallback-posted.json") ? parsePostedFile(JSON.parse(readFileSync("fallback-posted.json", "utf8"))) : [];
    const n = keys.length ? await new SupabaseRpcStore(need("SUPABASE_URL"), need("SUPABASE_SERVICE_ROLE_KEY")).confirmEmails(keys) : 0;
    console.log(`confirm-fallback: ${n} correos confirmados como publicados (de ${keys.length})`);
    summary([`### Vigilante · correo de respaldo: ${n}`]);
  } else throw new Error(`WATCH_UNKNOWN_COMMAND:${cmd}`);
}

if (process.argv[1] && /customer-watcher\/cli\.ts$/.test(process.argv[1])) main().catch(e => { console.error(`::error::${(e as Error).message}`); process.exit(1); });
