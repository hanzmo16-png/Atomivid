/**
 * Vigilancia permanente de Long Form (P0 2026-12-09). USD 0: no llama a ningún proveedor ni genera videos.
 * Dos señales, ambas sin contenido del cliente (solo conteos, etiquetas y firmas normalizadas):
 *  1. Trabajos de guion (`documentary_script_jobs`): fallos en la ventana, firmas repetidas y tasa de fallo.
 *     El 9-dic dos guiones de 30 min fallaron por la misma familia de causas y nada lo señaló.
 *  2. Canario del parser: las respuestas YA PAGADAS y guardadas se vuelven a leer con el código actual. Una
 *     respuesta completa que el código no puede leer, o fragmentos rechazados por el esquema, indican un formato
 *     nuevo del modelo o una regresión del parser antes de que un cliente vuelva a pagar por ello.
 */
import { z } from "zod";
import { readDocumentaryJson } from "@/lib/video/long-form/json-response";
import { readEditorialJson } from "@/lib/video/long-form/editorial-json";
import { collectFragments } from "@/lib/video/long-form/narrative-fragments";
import { PlanFragmentSchema, BeatFragmentSchema } from "@/lib/video/long-form/documentary-script";

export const WATCH_VERSION = "long-form-watch-v1" as const;

export type JobRow = { status: string; failure_kind: string | null; error_message: string | null; stage: string | null; updated_at: string; created_at: string };
export type StoredMessage = { stop_reason?: string | null; content?: Array<{ type: string; text?: string }> };

/**
 * Firma PÚBLICA de un fallo (auditoría Codex A4): solo códigos de una lista cerrada. El texto del error nunca sale:
 * lo que no coincide con un patrón conocido se publica como `otro#<hash>` (8 hex, no reversible). Las etapas, igual.
 */
const FAILURE_CODES: Array<[RegExp, string, string]> = [
  [/^El guion no avanzó/, "writer:no_progress", "el guion no avanzó (continuación sin fragmentos nuevos)"],
  [/^El guion quedó incompleto/, "writer:incomplete", "guion incompleto tras las continuaciones"],
  [/^El modelo devolvió un documento que no se pudo leer/, "response:unreadable", "respuesta ilegible"],
  [/^La respuesta alcanzó el límite de salida/, "response:max_tokens", "respuesta cortada por el límite de salida"],
  [/^El modelo no completó la respuesta/, "response:incomplete", "respuesta no completada"],
  [/^La respuesta no cumple el formato editorial/, "response:schema", "respuesta fuera del formato"],
  [/^La revisión editorial no cumple el formato/, "review:schema", "revisión editorial fuera del formato"],
  [/^El guion ensamblado no cumple/, "assembled:schema", "guion ensamblado fuera del formato"],
  [/^El plan visual/, "visual:plan", "plan visual de un bloque"],
  [/^La preparación se interrumpió/, "interrupted", "preparación interrumpida"],
  [/fragmentos citables|investigación/i, "research", "investigación de fuentes"],
  [/^El revisor citó/, "review:timing", "cita del revisor fuera de la apertura"],
  [/^El revisor no pudo respaldar/, "review:evidence", "citas del revisor sin respaldo"],
  [/^El revisor señala|^El guion mantiene observaciones editoriales/, "editorial:objection", "objeción editorial"],
  [/duraci[oó]n/i, "editorial:duration", "duración fuera de rango"],
  [/^No se pudo completar el guion/, "technical:generic", "fallo técnico genérico"],
  [/proveedor|disponibilidad|capacidad|presupuesto|periodo|l[ií]mite/i, "supply", "espera de proveedor o límite de gasto"],
];
const STAGES: Array<[RegExp, string]> = [
  [/^Investigando fuentes/, "investigación"], [/^Escribiendo la historia/, "escritura"], [/^Continuando el guion: plan/, "continuación: plan"],
  [/^Continuando el guion: bloques/, "continuación: bloques"], [/^Revisando el guion/, "revisión"], [/^Corrigiendo referencias/, "referencias del revisor"],
  [/^Comprobando calidad/, "calidad narrativa"], [/^Afinando la historia/, "corrección"], [/^Planificando imágenes/, "plan visual"],
  [/^Esperando disponibilidad|^En espera del próximo periodo/, "espera de proveedor"], [/^Reanudando/, "reanudación"], [/^En cola/, "en cola"],
  [/^Reemplazado/, "reemplazado"],
];
const hash8 = (s: string) => { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return h.toString(16).padStart(8, "0"); };
const KINDS = new Set(["technical", "editorial", "interrupted"]);
export function failureCode(message: string | null): { code: string; label: string } {
  const msg = (message ?? "").trim();
  for (const [re, code, label] of FAILURE_CODES) if (re.test(msg)) return { code, label };
  return { code: `otro#${hash8(msg)}`, label: "otro fallo (texto no publicado)" };
}
export function stageLabel(stage: string | null): string {
  const st = (stage ?? "").trim();
  for (const [re, label] of STAGES) if (re.test(st)) return label;
  return "otra";
}
export function failureSignature(row: Pick<JobRow, "failure_kind" | "error_message">): string {
  const kind = row.failure_kind && KINDS.has(row.failure_kind) ? row.failure_kind : "technical";
  const { code, label } = failureCode(row.error_message);
  return `${kind}/${code}: ${label}`;
}

export type JobFinding = { windowHours: number; total: number; failed: number; completed: number; failureRate: number;
  signatures: Array<{ signature: string; count: number; stages: string[] }>; stuckRunning: number; alert: boolean; reasons: string[] };

export const JOB_THRESHOLDS = { repeatedSignature: 2, failuresInWindow: 3, rateWithAtLeast: { rate: 0.5, failures: 2 }, stuckMinutes: 30 } as const;

export function analyzeJobs(rows: JobRow[], now: number, windowHours = 24): JobFinding {
  const since = now - windowHours * 3600_000;
  const inWindow = rows.filter(r => Date.parse(r.updated_at) >= since || Date.parse(r.created_at) >= since);
  const failed = inWindow.filter(r => r.status === "failed");
  const completed = inWindow.filter(r => r.status === "completed").length;
  const finished = failed.length + completed;
  const bySig = new Map<string, { count: number; stages: Set<string> }>();
  for (const r of failed) {
    const s = failureSignature(r);
    const e = bySig.get(s) ?? { count: 0, stages: new Set<string>() };
    e.count++; e.stages.add(stageLabel(r.stage));
    bySig.set(s, e);
  }
  const signatures = [...bySig].map(([signature, v]) => ({ signature, count: v.count, stages: [...v.stages].slice(0, 5) })).sort((a, b) => b.count - a.count);
  const stuckRunning = rows.filter(r => r.status === "running" && now - Date.parse(r.updated_at) > JOB_THRESHOLDS.stuckMinutes * 60_000).length;
  const failureRate = finished ? failed.length / finished : 0;
  const reasons: string[] = [];
  for (const s of signatures) if (s.count >= JOB_THRESHOLDS.repeatedSignature) reasons.push(`El mismo fallo se repitió ${s.count} veces en ${windowHours} h: ${s.signature}`);
  if (failed.length >= JOB_THRESHOLDS.failuresInWindow) reasons.push(`${failed.length} guiones fallidos en ${windowHours} h`);
  if (failed.length >= JOB_THRESHOLDS.rateWithAtLeast.failures && failureRate >= JOB_THRESHOLDS.rateWithAtLeast.rate)
    reasons.push(`Tasa de fallo ${Math.round(failureRate * 100)} % (${failed.length} de ${finished} terminados) en ${windowHours} h`);
  if (stuckRunning) reasons.push(`${stuckRunning} guion(es) «en curso» sin avance hace más de ${JOB_THRESHOLDS.stuckMinutes} min`);
  return { windowHours, total: inWindow.length, failed: failed.length, completed, failureRate, signatures, stuckRunning, alert: reasons.length > 0, reasons };
}

export type ResponseClass = "research" | "truncated" | "readable" | "fragments" | "rejected" | "unreadable" | "unknown";
/** Cómo lee HOY el código una respuesta guardada. Nunca devuelve texto de la respuesta. */
export function classifyStoredResponse(message: StoredMessage): { kind: ResponseClass; labels: string[] } {
  const content = Array.isArray(message.content) ? message.content : [];
  const msg = { stop_reason: message.stop_reason ?? null, content };
  if (content.some(b => b.type === "server_tool_use" || b.type === "web_search_tool_result")) return { kind: "research", labels: [] };
  if (msg.stop_reason === "max_tokens") {
    // Truncation is expected and continued; a truncation WITHOUT any text means the whole budget went to reasoning.
    const text = content.some(b => b.type === "text" && (b.text ?? "").trim());
    return { kind: "truncated", labels: text ? [] : ["stop:thinking_only"] };
  }
  if (msg.stop_reason !== "end_turn") return { kind: "unknown", labels: [`stop:${String(msg.stop_reason).slice(0, 20)}`] };
  const fragments = collectFragments({ beats: new Map(), rejected: 0 }, msg, PlanFragmentSchema, BeatFragmentSchema);
  const looksLikeFragments = content.some(b => b.type === "text" && /"fragment"\s*:\s*"(plan|beat)"/.test(b.text ?? ""));
  if (looksLikeFragments) {
    const labels = (fragments.issues ?? []).filter(l => l !== "plan:not_emitted");
    const ok = Boolean(fragments.plan) || fragments.beats.size > 0;
    // Read but refused by the schema (e.g. an out-of-contract value) is "rejected", not a parser failure.
    const unreadable = labels.some(l => l === "fragment:json_parse" || l === "fragment:duplicate_key") || !labels.length;
    return { kind: ok ? "fragments" : unreadable ? "unreadable" : "rejected", labels: ok ? labels : ["fragments:none_valid", ...labels] };
  }
  try { readDocumentaryJson(msg); return { kind: "readable", labels: [] }; } catch { /* try the editorial reader */ }
  try { readEditorialJson(msg, z.any()); return { kind: "readable", labels: ["editorial:orphan_close"] }; } catch { /* unreadable */ }
  return { kind: "unreadable", labels: ["document:unreadable"] };
}

export type CanaryFinding = { responses: number; byKind: Record<ResponseClass, number>; labels: Array<{ label: string; count: number }>; alert: boolean; reasons: string[] };
export function analyzeCanary(classes: Array<{ kind: ResponseClass; labels: string[] }>): CanaryFinding {
  const byKind = { research: 0, truncated: 0, readable: 0, fragments: 0, rejected: 0, unreadable: 0, unknown: 0 } as Record<ResponseClass, number>;
  const counts = new Map<string, number>();
  for (const c of classes) { byKind[c.kind]++; for (const l of c.labels) counts.set(l, (counts.get(l) ?? 0) + 1); }
  const labels = [...counts].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count).slice(0, 20);
  const reasons: string[] = [];
  if (byKind.unreadable) reasons.push(`${byKind.unreadable} respuesta(s) pagada(s) completas que el código actual no puede leer`);
  const schemaRejections = labels.filter(l => /^(plan|beat):/.test(l.label) && !l.label.startsWith("beat:repeated_opening")).reduce((s, l) => s + l.count, 0);
  if (schemaRejections >= 2) reasons.push(`${schemaRejections} fragmento(s) pagados rechazados por el esquema (formato nuevo del modelo)`);
  const thinkingOnly = counts.get("stop:thinking_only") ?? 0;
  if (thinkingOnly >= 2) reasons.push(`${thinkingOnly} respuestas sin texto: todo el límite se fue en razonamiento`);
  return { responses: classes.length, byKind, labels, alert: reasons.length > 0, reasons };
}

export function renderSummary(jobs: JobFinding, canary: CanaryFinding, ledger?: LedgerFinding): string {
  const alert = jobs.alert || canary.alert || Boolean(ledger?.alert);
  const lines = [`## Vigilancia Long Form (${WATCH_VERSION})`, "",
    `**Estado:** ${alert ? "ALERTA" : "sin alertas"} · USD 0 (solo lectura)`, "",
    `### Guiones (últimas ${jobs.windowHours} h)`, `- Terminados: ${jobs.completed} · Fallidos: ${jobs.failed} · Tasa de fallo: ${Math.round(jobs.failureRate * 100)} % · En curso sin avance: ${jobs.stuckRunning}`,
    ...jobs.signatures.slice(0, 8).map(s => `- ${s.count}× ${s.signature}${s.stages.length ? ` (etapa: ${s.stages.join(", ")})` : ""}`),
    "", "### Canario del parser (respuestas pagadas re-leídas con el código actual)",
    `- Respuestas: ${canary.responses} · legibles: ${canary.byKind.readable} · fragmentos: ${canary.byKind.fragments} · truncadas: ${canary.byKind.truncated} · investigación: ${canary.byKind.research} · rechazadas por esquema: ${canary.byKind.rejected} · ilegibles: ${canary.byKind.unreadable}`,
    ...canary.labels.slice(0, 10).map(l => `- ${l.count}× \`${l.label}\``),
    ...(ledger ? ["", "### Cobros del guion (sin importes)", `- Operaciones: ${ledger.operations} · pagadas más de una vez: ${ledger.duplicatePaid} · sin cerrar > ${LEDGER_THRESHOLDS.openStaleMinutes} min: ${ledger.openStale}`] : []),
    "", ...(alert ? ["### Motivos de la alerta", ...[...jobs.reasons, ...canary.reasons, ...(ledger?.reasons ?? [])].map(r => `- ${r}`)] : [])];
  return lines.join("\n");
}

/** Ledger rows of documentary script calls (no amounts are read or reported). */
export type LedgerRow = { project_id: string; shot_id: string; status: string; created_at: string };
export type LedgerFinding = { operations: number; duplicatePaid: number; openStale: number; alert: boolean; reasons: string[] };
export const LEDGER_THRESHOLDS = { openStaleMinutes: 30 } as const;
/**
 * Posibles cargos duplicados: la MISMA petición (proyecto + huella exacta; los reenvíos numerados `:resubmit-N` cuentan
 * como la misma) con más de un pago confirmado. Y cobros sin cerrar (reservado/enviado/en conciliación) más viejos que
 * el umbral: un trabajo colgado con dinero en el aire.
 */
export function analyzeLedger(rows: LedgerRow[], now: number): LedgerFinding {
  const committed = new Map<string, number>();
  for (const r of rows) {
    if (r.status !== "COMMITTED") continue;
    const key = `${r.project_id}|${r.shot_id.replace(/:resubmit-\d+$/, "")}`;
    committed.set(key, (committed.get(key) ?? 0) + 1);
  }
  const duplicatePaid = [...committed.values()].filter(n => n > 1).length;
  const openStale = rows.filter(r => ["RESERVED", "SUBMITTED", "PROVIDER_JOB_RECORDED", "RECONCILIATION_REQUIRED"].includes(r.status)
    && now - Date.parse(r.created_at) > LEDGER_THRESHOLDS.openStaleMinutes * 60_000).length;
  const reasons: string[] = [];
  if (duplicatePaid) reasons.push(`${duplicatePaid} petición(es) de guion pagada(s) más de una vez (posible cargo duplicado)`);
  if (openStale) reasons.push(`${openStale} cobro(s) de guion sin cerrar hace más de ${LEDGER_THRESHOLDS.openStaleMinutes} min`);
  return { operations: rows.length, duplicatePaid, openStale, alert: reasons.length > 0, reasons };
}
