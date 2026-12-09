/**
 * Fuentes de alertas para el canal WhatsApp. Todas son fuentes que YA existen en el repo; lo que no existe queda
 * como STUB explícito (no se inventan datos):
 *
 *  customer_failure   REAL  — issues `falla-cliente` que el vigilante abrió en esta revisión (watch.ts/cli.ts).
 *  critical_balance   REAL  — `public.pi_supply_alerts` nivel RED (outbox del Resource Sentinel, src/lib/supply/monitor.ts),
 *                             leído en el job `scan` (solo lectura, solo id/proveedor/nivel/hora).
 *  abnormal_spend     REAL (parcial) — `violations` del libro de costo del Corrector 2.0 (`corrector/cost.json` en la
 *                             rama `corrector/state`, cost-guard.ts: OVERSPEND apaga el gasto).
 *                     STUB  — gasto anormal de proveedores en general: no existe detector en el repo (providerSpendAnomalies).
 *  proposed_fix       REAL  — PRs BORRADOR abiertos del Corrector 2.0 (rama `corrector/<expediente>`).
 *  incident_resolved  REAL  — issues `falla-cliente` / `alerta-vigilante` cerrados en las últimas horas.
 *
 * Saldo crítico y gasto anormal no tenían issue: se abre uno (`alerta-vigilante`) como registro técnico, deduplicado
 * por marcador oculto, igual que las fallas de clientes.
 */
import { CORRECTOR_STATE_BRANCH } from "../../corrector/store";
import { existingKeys, idPrefix, OWNER_LOGIN, tableLabel, WATCH_LABEL, type Failure } from "../watch";
import type { AlertResult, Gh } from "../cli";
import { incidentKey, type Incident } from "./templates";
import { supabaseRpcUrl } from "./store";

export const EXTRA_LABEL = "alerta-vigilante";
export const EXTRA_MARKER = "alerta-vigilante-key";
export const RESOLVED_WINDOW_HOURS = 6;

export type SupplyAlert = { id: string; provider: string; level: "RED"; createdAt: string };

/** Job `scan` (llave de Supabase, sin GitHub): alertas RED recientes del outbox del Resource Sentinel. */
export async function scanSupplyAlerts(i: { supabaseUrl: string; key: string; nowMs: number; fetcher?: typeof fetch }): Promise<SupplyAlert[]> {
  const host = new URL(supabaseRpcUrl(i.supabaseUrl, "notification_claim")).hostname;
  const since = new Date(i.nowMs - 24 * 3_600_000).toISOString();
  const url = `https://${host}/rest/v1/pi_supply_alerts?select=id,provider,level,created_at&level=eq.RED&created_at=gte.${encodeURIComponent(since)}&order=created_at.asc&limit=50`;
  const r = await (i.fetcher ?? fetch)(url, { headers: { apikey: i.key, authorization: `Bearer ${i.key}`, accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
  if (!r.ok) throw new Error(`WATCH_SUPPLY_HTTP_${r.status}`);
  return parseSupplyAlerts(await r.json());
}

export function parseSupplyAlerts(rows: unknown): SupplyAlert[] {
  if (!Array.isArray(rows)) throw new Error("WATCH_SUPPLY_NOT_ARRAY");
  const out: SupplyAlert[] = [];
  for (const x of rows as Record<string, unknown>[]) {
    const id = String(x?.id ?? ""), provider = String(x?.provider ?? ""), at = Date.parse(String(x?.created_at ?? x?.createdAt ?? ""));
    if (x?.level !== "RED" || !/^[a-z0-9_:.-]{1,120}$/i.test(id) || !/^[a-z0-9_-]{1,32}$/.test(provider) || !Number.isFinite(at)) continue;
    out.push({ id, provider, level: "RED", createdAt: new Date(at).toISOString() });
  }
  return out;
}

/** STUB declarado: no hay detector de gasto anormal de proveedores en el repo. Devuelve [] hasta que exista una fuente. */
export function providerSpendAnomalies(): Incident[] { return []; }
export const PROVIDER_SPEND_SOURCE = "NO_SOURCE" as const;

async function json<T>(gh: Gh, path: string, what: string): Promise<T> {
  const r = await gh(path);
  if (!r.ok) throw new Error(`WATCH_GITHUB_${r.status}:${what}`);
  return await r.json() as T;
}

/** Violaciones del libro de costo del corrector (públicas en la rama de estado). 404 = aún no hay libro. */
export async function correctorViolations(gh: Gh): Promise<string[]> {
  const r = await gh(`/contents/corrector/cost.json?ref=${encodeURIComponent(CORRECTOR_STATE_BRANCH)}`);
  if (r.status === 404) return [];
  if (!r.ok) throw new Error(`WATCH_GITHUB_${r.status}:cost-ledger`);
  const j = await r.json() as { content?: string };
  const ledger = JSON.parse(Buffer.from(String(j.content ?? ""), "base64").toString("utf8")) as { violations?: unknown };
  return Array.isArray(ledger.violations) ? ledger.violations.filter((v): v is string => typeof v === "string" && /^[A-Z_]{3,30}:[A-Za-z0-9_.:-]{1,120}$/.test(v)) : [];
}

export function customerIncidents(r: Pick<AlertResult, "opened" | "overflowIssue" | "overflowCount">, key: (f: Failure) => string): Incident[] {
  const out: Incident[] = r.opened.map(o => ({
    key: incidentKey("customer_failure", key(o.failure)), kind: "customer_failure", ref: { type: "issue", number: o.number },
    category: tableLabel(o.failure.table), detail: `Trabajo ${idPrefix(o.failure.jobId)}`,
  }));
  if (r.overflowIssue) out.push({ key: incidentKey("customer_failure", `overflow:${r.overflowIssue}`), kind: "customer_failure", ref: { type: "issue", number: r.overflowIssue }, category: "Varias fallas agrupadas", detail: `${r.overflowCount} fallas` });
  return out;
}

function extraIssueBody(kind: "critical_balance" | "abnormal_spend", lines: string[], key: string, runUrl: string, quiet: boolean): string {
  return [
    quiet ? "Alerta del vigilante (aviso principal por WhatsApp; correo solo como respaldo)." : `@${OWNER_LOGIN} alerta del vigilante.`,
    "", ...lines, "", "Sin datos de clientes. Nada se recarga, se gasta ni se une sin tu autorización.",
    `Revisión que lo detectó: ${runUrl}`, "", `<!-- ${EXTRA_MARKER}:${key} -->`, `<!-- alerta-vigilante-kind:${kind} -->`,
  ].join("\n");
}

/**
 * Job `alert` (solo GITHUB_TOKEN). Abre los issues de registro de saldo crítico / gasto anormal que falten y arma
 * la lista completa de incidentes de esta revisión para el job `notify`.
 */
export async function collectExtraIncidents(i: { gh: Gh; nowMs: number; runUrl: string; supply: SupplyAlert[]; quiet: boolean }): Promise<Incident[]> {
  const { gh } = i;
  const out: Incident[] = [];
  const since30 = new Date(i.nowMs - 30 * 24 * 3_600_000).toISOString();
  const prior = await json<{ body?: string | null; pull_request?: unknown }[]>(gh, `/issues?labels=${EXTRA_LABEL}&state=all&since=${encodeURIComponent(since30)}&per_page=100`, "extra-list");
  const seen = existingKeys(prior.filter(x => !x.pull_request).map(x => x.body), EXTRA_MARKER);
  const assignees = i.quiet ? [] : [OWNER_LOGIN];
  let labelReady = false;
  const open = async (kind: "critical_balance" | "abnormal_spend", key: string, title: string, lines: string[]) => {
    if (!labelReady) {
      const l = await gh(`/labels/${EXTRA_LABEL}`);
      if (l.status === 404) { const c = await gh("/labels", { method: "POST", body: JSON.stringify({ name: EXTRA_LABEL, color: "fbca04", description: "Saldo crítico o gasto anormal detectado por el vigilante" }) }); if (!c.ok && c.status !== 422) throw new Error(`WATCH_GITHUB_${c.status}:extra-label`); }
      else if (!l.ok) throw new Error(`WATCH_GITHUB_${l.status}:extra-label`);
      labelReady = true;
    }
    const r = await gh("/issues", { method: "POST", body: JSON.stringify({ title, body: extraIssueBody(kind, lines, key, i.runUrl, i.quiet), labels: [EXTRA_LABEL], assignees }) });
    if (!r.ok) throw new Error(`WATCH_GITHUB_${r.status}:extra-issue`);
    return (await r.json() as { number: number }).number;
  };
  for (const s of i.supply) {
    const key = incidentKey("critical_balance", s.id);
    if (seen.has(key)) continue;
    const n = await open("critical_balance", key, `Alerta del vigilante: saldo crítico · ${s.provider}`, [`Proveedor: \`${s.provider}\``, "Nivel: RED (recarga urgente o proveedor no disponible)"]);
    seen.add(key);
    out.push({ key, kind: "critical_balance", ref: { type: "issue", number: n }, category: s.provider, detail: "Crítico (rojo)" });
  }
  for (const v of await correctorViolations(gh)) {
    const key = incidentKey("abnormal_spend", v);
    if (seen.has(key)) continue;
    const over = v.startsWith("OVERSPEND:");
    const n = await open("abnormal_spend", key, `Alerta del vigilante: gasto anormal · Corrector 2.0`, [`Origen: libro de costo del Corrector 2.0 (\`${CORRECTOR_STATE_BRANCH}\`)`, `Detalle: ${over ? "una llamada costó más de lo reservado; el gasto del corrector quedó apagado" : "violación de presupuesto registrada"}`]);
    seen.add(key);
    out.push({ key, kind: "abnormal_spend", ref: { type: "issue", number: n }, category: "Corrector 2.0", detail: over ? "Sobrecosto, gasto apagado" : "Violación de presupuesto" });
  }
  out.push(...providerSpendAnomalies());
  const pulls = await json<{ number: number; draft?: boolean; head?: { ref?: string } }[]>(gh, "/pulls?state=open&per_page=100", "pulls");
  for (const p of pulls) if (p.draft && /^corrector\/[A-Za-z0-9._-]{1,80}$/.test(p.head?.ref ?? "") && Number.isInteger(p.number))
    out.push({ key: incidentKey("proposed_fix", `pr:${p.number}`), kind: "proposed_fix", ref: { type: "pull", number: p.number }, category: "Corrector 2.0", detail: `PR borrador #${p.number}` });
  const sinceResolved = i.nowMs - RESOLVED_WINDOW_HOURS * 3_600_000;
  for (const label of [WATCH_LABEL, EXTRA_LABEL]) {
    const closed = await json<{ number: number; closed_at?: string | null; pull_request?: unknown }[]>(gh, `/issues?labels=${label}&state=closed&since=${encodeURIComponent(new Date(sinceResolved).toISOString())}&per_page=100`, "closed");
    for (const c of closed) if (!c.pull_request && Number.isInteger(c.number) && Date.parse(String(c.closed_at)) >= sinceResolved)
      out.push({ key: incidentKey("incident_resolved", `issue:${c.number}`), kind: "incident_resolved", ref: { type: "issue", number: c.number }, category: label === WATCH_LABEL ? "Falla de cliente" : "Alerta del vigilante", detail: `Issue #${c.number} cerrado` });
  }
  return out;
}
