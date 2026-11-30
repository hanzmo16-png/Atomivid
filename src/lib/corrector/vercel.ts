/**
 * Detección desde Vercel, en dos niveles:
 *  A) SIN secreto nuevo: los estados de despliegue que Vercel publica en GitHub (`deployment_status`), leídos con el token
 *     de la App DETECTOR (`deployments: read`). Detecta builds de Producción fallidos.
 *  B) CON `VERCEL_LOGS_READ_TOKEN` (opcional, solo en el environment `corrector-detector`): eventos del build fallido
 *     (`GET /v3/deployments/{id}/events`) y errores de ejecución del despliegue de Producción
 *     (`GET /v1/projects/{project}/deployments/{id}/runtime-logs`, lectura acotada en tiempo).
 * Vercel no ofrece tokens de solo lectura: el token debe ser de alcance PROYECTO (solo `atomivid`), con expiración corta,
 * y únicamente lo recibe el paso `detect` (que no ejecuta código del modelo ni de terceros). Todo texto es DATO NO CONFIABLE.
 */
import { extractFileHints, fromVercelError } from "./detect";
import { sanitize } from "../mystery-shopper/v3/detect";
import { SHA_RE, type Signal } from "./types";

export const VERCEL_API = "https://api.vercel.com";
export const VERCEL_PROJECT_ID = "prj_d2APVqG7KqQ7ZqZbUVaF50UUwOZQ";
export const VERCEL_TEAM_ID = "team_gEUqGWgyDDEzCFVpM5aoSOAO";

export type GhDeploymentStatus = { state: string; target_url?: string | null; log_url?: string | null; environment_url?: string | null; description?: string | null; creator?: { login?: string } | null };
export type GhDeployment = { id: number; sha: string; ref: string; environment: string; creator?: { login?: string } | null };

/** Nivel A: un build de Producción de Vercel que GitHub registra como failure/error. */
export function fromVercelDeploymentStatus(d: GhDeployment, st: GhDeploymentStatus, buildLog: string | null, at: string): Signal | null {
  if (!["failure", "error"].includes(st.state)) return null;
  if (!/^production$/i.test(d.environment)) return null;
  if (d.creator?.login !== "vercel[bot]" && st.creator?.login !== "vercel[bot]") return null; // solo lo que publica Vercel
  if (!SHA_RE.test(d.sha)) return null;
  const evidenceUrl = [st.log_url, st.target_url].find(u => typeof u === "string" && /^https:\/\/vercel\.com\//.test(u)) ?? null;
  if (!evidenceUrl) return null;
  const log = sanitize(buildLog ?? st.description ?? "build failed");
  const lines = log.split("\n");
  const sigLine = lines.find(l => /Type error|error TS\d+|Error:|Failed to compile|Module not found/i.test(l)) ?? lines.find(l => /error/i.test(l)) ?? "vercel build failed";
  return {
    origin: "vercel-build", source: `vercel-build:${d.environment}`, signature: sigLine, sha: d.sha, severity: "P1",
    evidenceUrl, excerpt: log.slice(-1500), fileHints: extractFileHints(log), observedAt: at,
  };
}

async function vjson(path: string, token: string, fetcher: typeof fetch) {
  const r = await fetcher(`${VERCEL_API}${path}`, { headers: { authorization: `Bearer ${token}` } });
  if (!r.ok) throw new Error(`VERCEL_${r.status}:${path.split("?")[0]}`);
  return r.json();
}

/** Nivel B: texto de los eventos del build (solo lectura). `idOrUrl` = id del despliegue o su hostname. */
export async function vercelBuildLog(idOrUrl: string, token: string, fetcher: typeof fetch = fetch): Promise<string> {
  if (!/^[A-Za-z0-9_.-]{4,200}$/.test(idOrUrl)) throw new Error("VERCEL_DEPLOYMENT_ID_INVALID");
  const dep = await vjson(`/v13/deployments/${encodeURIComponent(idOrUrl)}?teamId=${VERCEL_TEAM_ID}`, token, fetcher) as { id: string; projectId?: string };
  if (dep.projectId && dep.projectId !== VERCEL_PROJECT_ID) throw new Error("VERCEL_FOREIGN_PROJECT");
  const ev = await vjson(`/v3/deployments/${encodeURIComponent(dep.id)}/events?teamId=${VERCEL_TEAM_ID}&builds=1&direction=backward&limit=300`, token, fetcher) as { type?: string; payload?: { text?: string }; text?: string }[];
  return (Array.isArray(ev) ? ev : []).map(e => e.payload?.text ?? e.text ?? "").filter(Boolean).reverse().join("\n").slice(-20_000);
}

export type RuntimeRow = { level?: string; message?: string; requestPath?: string; responseStatusCode?: number; timestampInMs?: number; source?: string };

/** Agrupa errores de ejecución por (ruta, firma) y produce señales (máx. 5). */
export function signalsFromRuntimeRows(rows: RuntimeRow[], dep: { url: string; sha: string; inspectorUrl: string }, at: string): Signal[] {
  const groups = new Map<string, { row: RuntimeRow; count: number }>();
  for (const r of rows) {
    const lvl = r.level === "fatal" ? "fatal" : r.level === "error" || (r.responseStatusCode ?? 0) >= 500 ? "error" : null;
    if (!lvl || !r.message) continue;
    const route = (r.requestPath ?? "?").split("?")[0].slice(0, 120);
    const key = `${route}|${r.message.split("\n")[0].replace(/\d+/g, "<n>").slice(0, 200)}`;
    const g = groups.get(key); if (g) g.count++; else groups.set(key, { row: { ...r, level: lvl }, count: 1 });
  }
  const out: Signal[] = [];
  for (const { row, count } of [...groups.values()].sort((a, b) => b.count - a.count).slice(0, 5)) {
    const s = fromVercelError({ deploymentUrl: dep.inspectorUrl, deploymentSha: dep.sha, route: (row.requestPath ?? "?").split("?")[0], level: row.level!, message: row.message!.split("\n")[0], stack: row.message, count, at });
    if (s) out.push(s);
  }
  return out;
}

/** Nivel B: errores de ejecución del despliegue de Producción vigente (lectura del stream durante `windowMs`). */
export async function vercelRuntimeSignals(token: string, at: string, fetcher: typeof fetch = fetch, windowMs = 20_000): Promise<{ sha: string; signals: Signal[] }> {
  const list = await vjson(`/v6/deployments?projectId=${VERCEL_PROJECT_ID}&teamId=${VERCEL_TEAM_ID}&target=production&state=READY&limit=1`, token, fetcher) as { deployments: { uid: string; url: string; meta?: { githubCommitSha?: string }; inspectorUrl?: string }[] };
  const dep = list.deployments?.[0]; if (!dep) return { sha: "", signals: [] };
  const sha = dep.meta?.githubCommitSha ?? "";
  if (!SHA_RE.test(sha)) return { sha: "", signals: [] };
  const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), windowMs);
  const rows: RuntimeRow[] = [];
  try {
    const r = await fetcher(`${VERCEL_API}/v1/projects/${VERCEL_PROJECT_ID}/deployments/${dep.uid}/runtime-logs?teamId=${VERCEL_TEAM_ID}`, { headers: { authorization: `Bearer ${token}` }, signal: ctrl.signal });
    if (!r.ok) throw new Error(`VERCEL_${r.status}:runtime-logs`);
    const reader = r.body?.getReader(); let buf = "";
    while (reader && rows.length < 5000) {
      const { done, value } = await reader.read(); if (done) break;
      buf += Buffer.from(value).toString("utf8");
      let nl; while ((nl = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1); if (line) try { rows.push(JSON.parse(line)); } catch { /* línea no JSON: se ignora */ } }
    }
  } catch (e) { if ((e as Error).name !== "AbortError") throw e; }
  finally { clearTimeout(timer); }
  const inspectorUrl = dep.inspectorUrl && /^https:\/\/vercel\.com\//.test(dep.inspectorUrl) ? dep.inspectorUrl : `https://vercel.com/atomivid/atomivid/${dep.uid.replace(/^dpl_/, "")}`;
  return { sha, signals: signalsFromRuntimeRows(rows, { url: dep.url, sha, inspectorUrl }, at) };
}
