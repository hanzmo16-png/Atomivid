/**
 * VIGILANTE DE FALLAS DE CLIENTES — lógica pura (sin red). La usan `cli.ts` y sus pruebas.
 *
 * Fuente: la función de solo lectura `public.watcher_customer_failures` (migración 20261209042448), que entrega SOLO
 * metadatos técnicos: tabla, id, etapa (texto del sistema), tipo de falla, código/firma, intento y horas.
 * Este módulo vuelve a validar cada fila (lista cerrada de tablas, formas estrictas) y NUNCA publica contenido del
 * cliente: el repositorio es PÚBLICO, así que los avisos (issues) muestran solo un prefijo del id y una clave hasheada.
 */
import { createHash } from "node:crypto";

export const WATCH_LABEL = "falla-cliente";
export const KEY_MARKER = "falla-cliente-key";
export const OWNER_LOGIN = "hanzmo16-png";
export const DEFAULT_WINDOW_HOURS = 72;
export const MAX_ISSUES_PER_RUN = 10;
export const MAX_CORRECTOR_DISPATCH_PER_RUN = 1;

/** Tablas vigiladas y su nombre en español para Hans. Cualquier otra tabla se descarta. */
export const WATCH_TABLES: Record<string, string> = {
  documentary_script_jobs: "Guion de documental (Long Form)",
  video_requests: "Video",
  tts_jobs: "Narración (TTS)",
  podcast_episodes: "Podcast",
  podcast_studio_episodes: "Podcast Studio",
  avatars: "Avatar",
  user_voices: "Voz clonada",
  /** Rechazos de la API que bloquean al cliente ANTES de existir un trabajo (migración 20261212190000). */
  customer_failure_events: "Recorrido del cliente (la plataforma rechazó la acción)",
};

export type FailureRow = {
  job_table: string; job_id: string; stage: string | null; failure_kind: string | null; error_code: string | null;
  attempt: number | null; created_at: string; failed_at: string;
};
export type Failure = {
  table: string; jobId: string; stage: string; failureKind: string | null; errorCode: string | null; attempt: number;
  createdAt: string; failedAt: string;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CODE = /^[a-z0-9]{1,16}$/i;
const KIND = /^[a-z_]{1,32}$/;

/** Texto de etapa del sistema: sin controles, sin URLs ni correos, sin marcado, máximo 80 caracteres. */
export function cleanStage(s: string | null | undefined): string {
  const t = String(s ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/https?:\/\/\S+/gi, "[url]")
    .replace(/[^\s@]+@[^\s@]+/g, "[correo]")
    .replace(/[<>`*_[\]|#]/g, "")
    .replace(/@/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return (t || "sin etapa registrada").slice(0, 80);
}

/** Valida una fila de la función. Devuelve null si no tiene la forma esperada (falla cerrado, se ignora). */
export function parseRow(r: unknown): Failure | null {
  const x = r as Partial<FailureRow> | null;
  if (!x || typeof x !== "object") return null;
  if (typeof x.job_table !== "string" || !Object.prototype.hasOwnProperty.call(WATCH_TABLES, x.job_table)) return null;
  if (typeof x.job_id !== "string" || !UUID.test(x.job_id)) return null;
  const failedAt = Date.parse(String(x.failed_at)); const createdAt = Date.parse(String(x.created_at));
  if (!Number.isFinite(failedAt) || !Number.isFinite(createdAt)) return null;
  const code = x.error_code == null ? null : String(x.error_code);
  const kind = x.failure_kind == null ? null : String(x.failure_kind);
  const attempt = Number(x.attempt ?? 0);
  return {
    table: x.job_table, jobId: x.job_id.toLowerCase(), stage: cleanStage(x.stage),
    failureKind: kind && KIND.test(kind) ? kind : null,
    errorCode: code && CODE.test(code) ? code.toLowerCase() : null,
    attempt: Number.isInteger(attempt) && attempt >= 0 && attempt < 1000 ? attempt : 0,
    createdAt: new Date(createdAt).toISOString(), failedAt: new Date(failedAt).toISOString(),
  };
}

export function parseRows(rows: unknown): Failure[] {
  if (!Array.isArray(rows)) throw new Error("WATCH_ROWS_NOT_ARRAY");
  return rows.map(parseRow).filter((f): f is Failure => !!f);
}

/**
 * Lee `failures.json`, que escribe `scan` con las fallas YA normalizadas (camelCase: table, jobId, failedAt…).
 * Bug del run 48292754470: `alert` las releía con `parseRows` (que espera la forma snake_case de la base) y las
 * descartaba TODAS en silencio → «0 avisos nuevos» aunque scan encontró 1. Aquí se acepta la forma normalizada y se
 * vuelve a validar con las mismas reglas; si alguna entrada no pasa, se falla en rojo (nunca se pierde una falla sin aviso).
 */
export function parseScanFile(entries: unknown): Failure[] {
  if (!Array.isArray(entries)) throw new Error("WATCH_SCAN_FILE_NOT_ARRAY");
  return entries.map((e, i) => {
    const x = e as Record<string, unknown> | null;
    if (!x || typeof x !== "object") throw new Error(`WATCH_SCAN_FILE_INVALID:${i}`);
    const snake = "job_table" in x || "job_id" in x;
    const f = parseRow(snake ? x : { job_table: x.table, job_id: x.jobId, stage: x.stage, failure_kind: x.failureKind, error_code: x.errorCode, attempt: x.attempt, created_at: x.createdAt, failed_at: x.failedAt });
    if (!f) throw new Error(`WATCH_SCAN_FILE_INVALID:${i}`);
    return f;
  });
}

/**
 * Identidad de UNA falla: el mismo trabajo con el mismo código (estable, ver watcher_stable_code) avisa una sola vez.
 * Antes la clave incluía el intento y el código era el md5 del mensaje crudo: cada reintento con otros números o ids
 * abría otro aviso (issues #436/#437 del 12/12: el mismo trabajo, dos avisos). Un error DISTINTO sí avisa de nuevo.
 * Se publica hasheada para no exponer el id completo en un repo público.
 */
export function dedupeKey(f: Pick<Failure, "table" | "jobId" | "errorCode"> & Partial<Pick<Failure, "attempt">>): string {
  return createHash("sha256").update(`${f.table}:${f.jobId}:${f.errorCode ?? "-"}`).digest("hex").slice(0, 24);
}

/** Claves ya avisadas, leídas del marcador oculto en el cuerpo de los issues existentes. */
export function existingKeys(bodies: (string | null | undefined)[], marker: string = KEY_MARKER): Set<string> {
  const out = new Set<string>();
  const re = new RegExp(`<!--\\s*${marker}:([a-f0-9]{24})\\s*-->`, "g");
  for (const b of bodies) for (const m of String(b ?? "").matchAll(re)) out.add(m[1]);
  return out;
}

/** Qué avisar en esta corrida: nuevas, sin repetir dentro de la misma tanda, las más antiguas primero; el resto se resume. */
export function planAlerts(failures: Failure[], seen: Set<string>, max = MAX_ISSUES_PER_RUN): { toOpen: Failure[]; overflow: Failure[] } {
  const fresh: Failure[] = []; const batch = new Set<string>();
  for (const f of [...failures].sort((a, b) => a.failedAt.localeCompare(b.failedAt))) {
    const k = dedupeKey(f);
    if (seen.has(k) || batch.has(k)) continue;
    batch.add(k); fresh.push(f);
  }
  return { toOpen: fresh.slice(0, max), overflow: fresh.slice(max) };
}

/** Hora legible en Cancún (America/Cancun, UTC−5). */
export function cancunTime(iso: string): string {
  const s = new Intl.DateTimeFormat("es-MX", { timeZone: "America/Cancun", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(iso));
  return `${s.replace(/\u00a0|\u202f/g, " ")} (hora de Cancún)`;
}

export function sinceIso(nowMs: number, windowHours = DEFAULT_WINDOW_HOURS): string {
  const h = Number.isFinite(windowHours) && windowHours >= 1 && windowHours <= 24 * 14 ? windowHours : DEFAULT_WINDOW_HOURS;
  return new Date(nowMs - h * 3_600_000).toISOString();
}

export const idPrefix = (id: string) => id.slice(0, 8);
export const tableLabel = (t: string) => WATCH_TABLES[t] ?? t;
const KIND_ES: Record<string, string> = { technical: "técnica", editorial: "editorial", interrupted: "interrumpida", rejected: "rechazo de la plataforma (4xx repetido)", server_error: "error del servidor (5xx)" };
export const kindLabel = (k: string | null) => (k ? `${KIND_ES[k] ?? k} (\`${k}\`)` : "no registrado");

/** Solo las fallas técnicas de guion con código pueden pasar al corrector (categoría `documentary-script-failure`). */
export function correctorEligible(f: Failure): boolean {
  return f.table === "documentary_script_jobs" && f.failureKind === "technical" && !!f.errorCode;
}

/** Clave estable de la etapa: «Continuando el guion: plan narrativo» → «continuando-el-guion-plan-narrativo». */
export function stageKey(stage: string): string {
  const k = stage.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/\d+/g, "n").replace(/[^a-z]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60).replace(/-+$/g, "");
  return k || "sin-etapa";
}

export const FAILURE_REF_RE = /^[a-z_]{3,40}:[a-z-]{1,60}:[a-z_]{1,32}:[a-z0-9]{1,16}$/;
/** Referencia que viaja al corrector: tabla:etapa:tipo:código. Sin ids, sin contenido. */
export function failureRef(f: Failure): string {
  const ref = `${f.table}:${stageKey(f.stage)}:${f.failureKind ?? "unknown"}:${f.errorCode ?? "none"}`;
  if (!FAILURE_REF_RE.test(ref)) throw new Error("WATCH_FAILURE_REF_INVALID");
  return ref;
}

export function issueTitle(f: Failure): string {
  return `Falla de cliente: ${tableLabel(f.table)} · ${f.stage.slice(0, 50)}${f.errorCode ? ` · ${f.errorCode}` : ""}`.slice(0, 200);
}

export type CorrectorNote = "dispatched" | "not-eligible" | "disabled" | "limit" | "error";
const CORRECTOR_TEXT: Record<CorrectorNote, string> = {
  dispatched: "Se envió al Corrector 2.0 para diagnóstico. Si prepara un arreglo, llegará como PR borrador con pruebas; la llamada al modelo espera tu aprobación y nada se une sin tu OK.",
  "not-eligible": "Este tipo de falla todavía no está en lo que el corrector tiene permitido reparar: solo aviso.",
  disabled: "El envío al corrector está apagado (CUSTOMER_WATCHER_CORRECTOR ≠ true): solo aviso.",
  limit: "Ya se envió otra falla al corrector en esta revisión (máximo 1 por revisión): solo aviso.",
  error: "No se pudo enviar al corrector en esta revisión; revisa el run del vigilante.",
};

/**
 * `quiet` (solo con WhatsApp como canal principal): sin @mención para que GitHub no mande correo al abrirlo; si
 * WhatsApp falla o no confirma, el job `fallback` menciona a Hans en un comentario (correo de respaldo).
 */
export function issueBody(f: Failure, note: CorrectorNote, runUrl: string, opts: { quiet?: boolean } = {}): string {
  return [
    opts.quiet ? "Un cliente tuvo una falla en Atomivid (aviso principal por WhatsApp; correo solo como respaldo)." : `@${OWNER_LOGIN} un cliente tuvo una falla en Atomivid.`,
    "",
    "| Dato | Valor |",
    "|---|---|",
    `| Tabla | ${tableLabel(f.table)} (\`${f.table}\`) |`,
    `| Etapa | ${f.stage} |`,
    `| Código | ${f.errorCode ?? "sin código"} |`,
    `| Tipo de falla | ${kindLabel(f.failureKind)} |`,
    `| Intento | ${f.attempt} |`,
    `| Hora de la falla | ${cancunTime(f.failedAt)} |`,
    `| Trabajo creado | ${cancunTime(f.createdAt)} |`,
    `| Referencia | id que empieza con \`${idPrefix(f.jobId)}\` |`,
    "",
    `**Corrector:** ${CORRECTOR_TEXT[note]}`,
    "",
    "Este aviso no incluye contenido ni datos del cliente (el repositorio es público). Para ver el detalle, búscalo en Supabase por el inicio del id.",
    `Revisión que lo detectó: ${runUrl}`,
    "",
    `<!-- ${KEY_MARKER}:${dedupeKey(f)} -->`,
  ].join("\n");
}

export function overflowBody(rest: Failure[], runUrl: string, opts: { quiet?: boolean } = {}): string {
  const lines = rest.slice(0, 50).map(f => `- ${tableLabel(f.table)} · ${f.stage} · ${f.errorCode ?? "sin código"} · ${cancunTime(f.failedAt)}`);
  const more = rest.length > 50 ? [`- … y ${rest.length - 50} más.`] : [];
  // Todas las claves quedan marcadas (también las que no se listan) para que no se vuelvan a avisar.
  const markers = rest.map(f => `<!-- ${KEY_MARKER}:${dedupeKey(f)} -->`);
  return [`${opts.quiet ? "" : `@${OWNER_LOGIN} `}hubo ${rest.length} fallas de clientes más en esta revisión (se agrupan para no llenarte de correos):`, "", ...lines, ...more, "", `Revisión: ${runUrl}`, "", ...markers].join("\n");
}
