/**
 * Biblioteca (P0 2026-12-09): reintentar ya existía (retryScriptJob). Aquí: empezar desde cero, eliminar uno y
 * eliminar varios. Reglas, todas comprobadas en el servidor con el dueño de la fila:
 *  - Nunca se elimina un video terminado ni un trabajo en curso: solo guiones fallidos o en cola, y solicitudes
 *    fallidas o sin empezar sin video final.
 *  - Nunca se elimina nada con un cobro sin cerrar en el registro de gasto (reservado, enviado o en conciliación):
 *    esa operación tiene que poder conciliarse primero.
 *  - El registro de gasto (pi_paid_operations) y las respuestas pagadas guardadas (`<proyecto>/paid/…`) son evidencia
 *    contable: nunca se modifican ni se borran.
 *  - Cada borrado es compare-and-set sobre el estado y la versión leídos (doble clic, dos pestañas o un trabajador que
 *    retoma la fila en medio: se rechaza, no se borra).
 *  - El almacenamiento que se limpia es SOLO el prefijo propio de la solicitud (`<id>/…`), nunca recursos compartidos
 *    (`long-form/…`, cachés de voz, catálogos), nunca `paid/` y nunca un `final.mp4`.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { stableHash } from "@/lib/production-intelligence/canonical";
import { documentaryLedgerScopeFor, MAX_EDITORIAL_ROUNDS, MAX_RESUBMITS, MAX_SCRIPT_RETRIES } from "./long-form/script-jobs";
import type { ScriptJobInput } from "./long-form/script-job-types";

export const OPEN_LEDGER_STATUSES = ["RESERVED", "SUBMITTED", "PROVIDER_JOB_RECORDED", "RECONCILIATION_REQUIRED"] as const;
export const DELETABLE_SCRIPT_JOB_STATUSES = ["failed", "queued"] as const;
// `script_ready` is NOT deletable: for Long Form it holds the approved, paid script (finish_documentary_script_job).
export const DELETABLE_REQUEST_STATUSES = ["failed", "pending"] as const;
export const MAX_BULK_DELETE = 50;
/**
 * Auditoría Codex A2 (atomicidad frente a TODOS los escritores): la base de datos no obliga a cada escritor de
 * pi_paid_operations a bloquear la fila de la solicitud (solo los Reels con tope lo hacen), así que un borrado no
 * puede ser atómico con un escritor arbitrario sin una migración. En su lugar, una garantía por construcción: todo
 * escritor de cobros de una solicitud es un proceso de vida acotada —función de Vercel (≤ 300 s) o job de GitHub
 * Actions (≤ 6 h de ejecución; un job en cola se cancela a las 24 h)—. Si la solicitud no tuvo NINGUNA actividad
 * (creación, inicio de render, espera de suministro, operación del registro de gasto) en más de este plazo, no
 * puede existir ningún escritor vivo para ella. La comprobación posterior al borrado (reinserción exacta) se mantiene
 * como segunda barrera.
 */
export const WRITER_QUIET_HOURS = 36;
const BUCKET = "videos";

export type ItemOutcome = { id: string; outcome: "deleted" | "refused"; reason?: string; removedFiles?: number };

export const LIBRARY_MESSAGES = {
  notFound: "No existe o no es tuyo.",
  running: "Está en curso: espera a que termine o falle antes de eliminarlo.",
  completed: "Es un trabajo terminado: no se elimina desde aquí.",
  openCharge: "Tiene un cobro del proveedor sin cerrar; se podrá eliminar cuando se concilie (no se pierde dinero).",
  changed: "Cambió mientras lo eliminabas (otra pestaña o un trabajador lo retomó). Vuelve a cargar la página.",
  budgetBound: "Tiene un presupuesto de recuperación autorizado asociado; no se elimina.",
  hasVideo: "Tiene un video renderizado guardado; no se elimina para no perderlo.",
  storage: "Se eliminó el proyecto, pero no se pudieron limpiar todos sus archivos temporales; no afecta a nada más.",
  freshNotFailed: "Solo se puede empezar desde cero un guion que falló.",
  freshFailed: "No se pudo crear el trabajo nuevo. No se cobró nada; inténtalo de nuevo.",
  costRecord: "Tiene costos registrados: se conserva para que la contabilidad de lo gastado no se pierda.",
  unverifiable: "No se pudo verificar su estado de cobro o sus archivos; no se eliminó nada. Inténtalo más tarde.",
  recentActivity: `Tuvo actividad hace menos de ${WRITER_QUIET_HOURS} h: se podrá eliminar pasado ese plazo, para que ningún proceso en curso pueda quedar cobrando sin su proyecto.`,
  restoreFailed: "Apareció un cobro mientras se eliminaba y no se pudo restaurar la fila automáticamente; sus archivos y el registro de gasto se conservan. Avisa al soporte.",
} as const;

async function hasOpenCharge(service: SupabaseClient, projectId: string): Promise<boolean | "unknown"> {
  const { data, error } = await service.from("pi_paid_operations").select("idempotency_key").eq("project_id", projectId)
    .in("status", [...OPEN_LEDGER_STATUSES]).limit(1);
  if (error) return "unknown";
  return (data?.length ?? 0) > 0;
}

/** Eliminar guiones (uno o varios). Sin almacenamiento propio: sus respuestas pagadas viven en el proyecto del
 * registro de gasto, que puede compartir otro trabajo con los mismos datos, y son evidencia contable. */
export async function deleteScriptJobs(userId: string, ids: string[], service: SupabaseClient): Promise<ItemOutcome[]> {
  const out: ItemOutcome[] = [];
  for (const id of [...new Set(ids)].slice(0, MAX_BULK_DELETE)) {
    const { data: job } = await service.from("documentary_script_jobs").select("id,user_id,status,updated_at,input")
      .eq("id", id).eq("user_id", userId).maybeSingle();
    if (!job) { out.push({ id, outcome: "refused", reason: LIBRARY_MESSAGES.notFound }); continue; }
    if (job.status === "running") { out.push({ id, outcome: "refused", reason: LIBRARY_MESSAGES.running }); continue; }
    if (!(DELETABLE_SCRIPT_JOB_STATUSES as readonly string[]).includes(job.status)) { out.push({ id, outcome: "refused", reason: LIBRARY_MESSAGES.completed }); continue; }
    const scope = documentaryLedgerScopeFor(job);
    if (!scope) { out.push({ id, outcome: "refused", reason: LIBRARY_MESSAGES.unverifiable }); continue; }
    const open = await hasOpenCharge(service, scope);
    if (open !== false) { out.push({ id, outcome: "refused", reason: open === "unknown" ? LIBRARY_MESSAGES.unverifiable : LIBRARY_MESSAGES.openCharge }); continue; }
    const { data: removed, error } = await service.from("documentary_script_jobs").delete()
      .eq("id", id).eq("user_id", userId).eq("status", job.status).eq("updated_at", job.updated_at).select("id");
    if (error) { out.push({ id, outcome: "refused", reason: error.code === "23503" ? LIBRARY_MESSAGES.budgetBound : LIBRARY_MESSAGES.changed }); continue; }
    out.push(removed?.length === 1 ? { id, outcome: "deleted" } : { id, outcome: "refused", reason: LIBRARY_MESSAGES.changed });
  }
  return out;
}

type StorageEntry = { name: string; id: string | null };
/** Archivos bajo `<prefix>/`, recursivo y acotado. `paid/` (evidencia contable) nunca se recorre. */
export async function requestOwnedFiles(service: SupabaseClient, prefix: string, cap = 2000): Promise<string[] | null> {
  const files: string[] = [];
  const queue = [prefix];
  while (queue.length) {
    const dir = queue.shift()!;
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await service.storage.from(BUCKET).list(dir, { limit: 1000, offset });
      if (error) return null;
      const page = (data ?? []) as StorageEntry[];
      for (const entry of page) {
        const path = `${dir}/${entry.name}`;
        if (entry.id === null) { if (path !== `${prefix}/paid`) queue.push(path); continue; }
        files.push(path);
        if (files.length > cap) return null;
      }
      if (page.length < 1000) break;
    }
  }
  return files;
}

export function isProtectedPath(prefix: string, path: string): boolean {
  return !path.startsWith(`${prefix}/`) || path.startsWith(`${prefix}/paid/`) || /(^|\/)final\.mp4$/.test(path);
}

/** Eliminar solicitudes fallidas o sin empezar (uno o varios), con su almacenamiento propio. */
/** Last moment any writer could have been started for this request, from the row and its ledger. */
async function quietSinceWriters(service: SupabaseClient, req: { id: string; created_at?: string | null; render_started_at?: string | null; supply_wait_started_at?: string | null },
  now: number): Promise<boolean | "unknown"> {
  const { data, error } = await service.from("pi_paid_operations").select("created_at,updated_at").eq("project_id", req.id)
    .order("created_at", { ascending: false }).limit(1);
  if (error) return "unknown";
  const stamps = [req.created_at, req.render_started_at, req.supply_wait_started_at, data?.[0]?.created_at, data?.[0]?.updated_at];
  if (!req.created_at || stamps.some(t => t && !Number.isFinite(Date.parse(String(t))))) return "unknown";
  const last = Math.max(...stamps.filter(Boolean).map(t => Date.parse(String(t))));
  return now - last > WRITER_QUIET_HOURS * 3600_000;
}

export async function deleteVideoRequests(userId: string, ids: string[], service: SupabaseClient, now = Date.now()): Promise<ItemOutcome[]> {
  const out: ItemOutcome[] = [];
  for (const id of [...new Set(ids)].slice(0, MAX_BULK_DELETE)) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) { out.push({ id, outcome: "refused", reason: LIBRARY_MESSAGES.notFound }); continue; }
    const { data: req } = await service.from("video_requests").select("id,user_id,status,video_path,render_attempts,created_at,render_started_at,supply_wait_started_at")
      .eq("id", id).eq("user_id", userId).maybeSingle();
    if (!req) { out.push({ id, outcome: "refused", reason: LIBRARY_MESSAGES.notFound }); continue; }
    if (req.status === "processing") { out.push({ id, outcome: "refused", reason: LIBRARY_MESSAGES.running }); continue; }
    if (!(DELETABLE_REQUEST_STATUSES as readonly string[]).includes(req.status) || req.video_path) { out.push({ id, outcome: "refused", reason: LIBRARY_MESSAGES.completed }); continue; }
    const open = await hasOpenCharge(service, id);
    if (open !== false) { out.push({ id, outcome: "refused", reason: open === "unknown" ? LIBRARY_MESSAGES.unverifiable : LIBRARY_MESSAGES.openCharge }); continue; }
    const quiet = await quietSinceWriters(service, req, now);
    if (quiet !== true) { out.push({ id, outcome: "refused", reason: quiet === "unknown" ? LIBRARY_MESSAGES.unverifiable : LIBRARY_MESSAGES.recentActivity }); continue; }
    // generation_costs cascades with the row: a request with recorded spend is kept so its cost history survives.
    const { data: cost, error: costError } = await service.from("generation_costs").select("estimated_cost_usd").eq("request_id", id).maybeSingle();
    if (costError) { out.push({ id, outcome: "refused", reason: LIBRARY_MESSAGES.unverifiable }); continue; }
    if (cost && Number(cost.estimated_cost_usd) > 0) { out.push({ id, outcome: "refused", reason: LIBRARY_MESSAGES.costRecord }); continue; }
    const files = await requestOwnedFiles(service, id);
    // Unknown storage (listing failed or too large) → nothing is deleted: a final.mp4 could not be ruled out.
    if (files === null) { out.push({ id, outcome: "refused", reason: LIBRARY_MESSAGES.unverifiable }); continue; }
    if (files.some(f => /(^|\/)final\.mp4$/.test(f))) { out.push({ id, outcome: "refused", reason: LIBRARY_MESSAGES.hasVideo }); continue; }
    // Row first (compare-and-set): if a retry took the request meanwhile, nothing is deleted at all.
    // (video_requests has no updated_at: the version is status + render_attempts + no video.)
    const costRow = cost ? (await service.from("generation_costs").select("*").eq("request_id", id).maybeSingle()).data : null;
    let q = service.from("video_requests").delete().eq("id", id).eq("user_id", userId).eq("status", req.status).is("video_path", null);
    q = req.render_attempts == null ? q.is("render_attempts", null) : q.eq("render_attempts", req.render_attempts);
    const { data: removed, error } = await q.select("*");
    if (error || removed?.length !== 1) { out.push({ id, outcome: "refused", reason: LIBRARY_MESSAGES.changed }); continue; }
    // Auditoría Codex A2: the ledger check and the DELETE are separate statements. A late worker of an earlier attempt
    // (closed as failed while it still ran) could open a charge in between without changing status/render_attempts.
    // Re-check AFTER the delete and BEFORE touching storage: if a charge is open now, the exact row (and its cost row)
    // is restored and nothing else is removed. A charge opened even later still lands under `<id>/paid/` and in the
    // ledger, which this action never deletes, so no paid evidence can be lost.
    const late = await hasOpenCharge(service, id);
    if (late !== false) {
      const { error: restoreError } = await service.from("video_requests").insert(removed[0]);
      if (!restoreError && costRow) await service.from("generation_costs").insert(costRow);
      out.push({ id, outcome: "refused", reason: restoreError ? LIBRARY_MESSAGES.restoreFailed : late === "unknown" ? LIBRARY_MESSAGES.unverifiable : LIBRARY_MESSAGES.openCharge });
      continue;
    }
    const removable = files.filter(f => !isProtectedPath(id, f));
    let removedFiles = 0, storageOk = true;
    for (let i = 0; i < removable.length; i += 100) {
      const chunk = removable.slice(i, i + 100);
      const { error: rmError } = await service.storage.from(BUCKET).remove(chunk);
      if (rmError) storageOk = false; else removedFiles += chunk.length;
    }
    out.push({ id, outcome: "deleted", removedFiles, ...(storageOk ? {} : { reason: LIBRARY_MESSAGES.storage }) });
  }
  return out;
}

/** Sal determinista de «Empezar desde cero»: la misma versión de la fila fallida da la misma sal (doble clic = un
 * solo trabajo nuevo); un intento posterior sobre otra versión da otra. */
export function freshStartSalt(job: { id: string; updated_at: string }): string {
  return stableHash({ freshStartOf: job.id, version: job.updated_at }, 16);
}

/** error_code that fences an original replaced by «Empezar desde cero» (failure_kind has a DB CHECK: no new value). */
export const FRESH_FENCE_PREFIX = "fresh-";

/**
 * Empezar desde cero: un trabajo NUEVO con los mismos datos y un ámbito de registro de gasto nuevo (la sal entra en
 * el proyecto), así que ninguna respuesta guardada del intento fallido —ni el plan rechazado ni un borrador corrupto—
 * se reutiliza, y no hereda reintentos, rondas ni etapa.
 *
 * Auditoría Codex A1 (2026-12-09): el original se CERCA antes de crear el nuevo, con un compare-and-set sobre su
 * versión: contadores al máximo (retryPatch ya no ofrece «Reintentar»/«Reanudar» ni otra ronda) y error_code
 * `fresh-…` (la reanudación autorizada exige el código que vio el dueño). Si otra pestaña lo reanudó antes, el CAS
 * falla y NO se crea nada. Tras la cerca se vuelve a mirar el registro de gasto: con un cobro abierto se retira la
 * cerca (CAS) y no se crea nada. Solo entonces se crea el nuevo y se borra el original (CAS sobre la versión cercada).
 * Doble clic / reintento de la acción: el trabajo nuevo se encuentra por `input.freshStartOf` y se devuelve el mismo.
 */
export async function startFreshScriptJob(userId: string, id: string, service: SupabaseClient):
  Promise<{ outcome: "created"; id: string; status: string; previous: ItemOutcome } | { outcome: "refused"; reason: string }> {
  const already = await service.from("documentary_script_jobs").select("id,status").eq("user_id", userId).eq("input->>freshStartOf", id).maybeSingle();
  if (already.error) return { outcome: "refused", reason: LIBRARY_MESSAGES.unverifiable };
  if (already.data) {
    const [res] = await deleteScriptJobs(userId, [id], service);
    // Original already gone (the first click removed it): report it as removed, not as «not found».
    const previous: ItemOutcome = res.reason === LIBRARY_MESSAGES.notFound ? { id, outcome: "deleted" } : res;
    return { outcome: "created", id: already.data.id as string, status: already.data.status as string, previous };
  }
  const { data: job } = await service.from("documentary_script_jobs").select("id,user_id,status,updated_at,input,topic,retry_count,editorial_rounds,resubmit_allowance,error_code")
    .eq("id", id).eq("user_id", userId).maybeSingle();
  if (!job) return { outcome: "refused", reason: LIBRARY_MESSAGES.notFound };
  if (job.status !== "failed") return { outcome: "refused", reason: LIBRARY_MESSAGES.freshNotFailed };
  const input = job.input as ScriptJobInput | null;
  if (!input?.fields) return { outcome: "refused", reason: LIBRARY_MESSAGES.freshFailed };
  const oldScope = documentaryLedgerScopeFor(job);
  if (!oldScope) return { outcome: "refused", reason: LIBRARY_MESSAGES.unverifiable };
  const refuseOpen = (open: boolean | "unknown") => ({ outcome: "refused" as const, reason: open === "unknown" ? LIBRARY_MESSAGES.unverifiable : LIBRARY_MESSAGES.openCharge });
  const before = await hasOpenCharge(service, oldScope);
  if (before !== false) return refuseOpen(before);
  const freshStart = freshStartSalt(job);
  // 1) Fence the original on its exact version. A concurrent «Reintentar» (it CASes the same updated_at) loses or wins
  //    here; if it won, the row is queued/running and nothing new is created.
  const fencedAt = new Date().toISOString();
  const fence = { retry_count: Math.max(Number(job.retry_count) || 0, MAX_SCRIPT_RETRIES), editorial_rounds: Math.max(Number(job.editorial_rounds) || 0, MAX_EDITORIAL_ROUNDS),
    resubmit_allowance: Math.max(Number(job.resubmit_allowance) || 0, MAX_RESUBMITS), error_code: `${FRESH_FENCE_PREFIX}${freshStart.slice(0, 8)}`,
    stage: "Reemplazado por un guion nuevo desde cero", updated_at: fencedAt };
  const { data: fenced, error: fenceError } = await service.from("documentary_script_jobs").update(fence)
    .eq("id", id).eq("user_id", userId).eq("status", "failed").eq("updated_at", job.updated_at).select("id");
  if (fenceError || fenced?.length !== 1) return { outcome: "refused", reason: LIBRARY_MESSAGES.changed };
  // 2) Re-check money AFTER the fence: nothing new can start on the original now, but a charge opened just before must
  //    settle first. Lift the fence (CAS on our own version) and create nothing.
  const after = await hasOpenCharge(service, oldScope);
  if (after !== false) {
    await service.from("documentary_script_jobs").update({ retry_count: job.retry_count, editorial_rounds: job.editorial_rounds, resubmit_allowance: job.resubmit_allowance,
      error_code: job.error_code ?? null, stage: "Fallo técnico", updated_at: new Date().toISOString() })
      .eq("id", id).eq("user_id", userId).eq("status", "failed").eq("updated_at", fencedAt);
    return refuseOpen(after);
  }
  // 3) Create the new job. recoverLegacyOperator=false: the internal legacy pool must not replay into it either.
  const fresh: ScriptJobInput = { ...input, recoverLegacyOperator: false, freshStart, freshStartOf: id };
  const inputHash = stableHash({ fields: input.fields, version: "durable-documentary-v1", freshStart }, 32);
  const { error } = await service.from("documentary_script_jobs").upsert({ user_id: userId, input_hash: inputHash, topic: job.topic, input: fresh },
    { onConflict: "user_id,input_hash", ignoreDuplicates: true });
  if (error) return { outcome: "refused", reason: LIBRARY_MESSAGES.freshFailed };
  const { data: created } = await service.from("documentary_script_jobs").select("id,status").eq("user_id", userId).eq("input_hash", inputHash).maybeSingle();
  if (!created) return { outcome: "refused", reason: LIBRARY_MESSAGES.freshFailed };
  // 4) Remove the fenced original (CAS on the fenced version inside deleteScriptJobs).
  const [previous] = await deleteScriptJobs(userId, [id], service);
  return { outcome: "created", id: created.id as string, status: created.status as string, previous };
}
