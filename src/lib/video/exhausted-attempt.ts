import type { SupabaseClient } from "@supabase/supabase-js";
import { releaseUnusedJobSupply } from "@/lib/supply/job";
import { encodeStoredFailure } from "./failure-action";
import { isExhaustedStaleAttempt, isRenderStale, type RenderStartRow } from "./render-guard";
import { MAX_RENDER_ATTEMPTS, SUPPLY_WAIT_MAX_MS } from "./limits";
import { EXHAUSTED_ATTEMPT_CLOSED, STALE_LONG_FORM_ATTEMPT_CLOSED, SUPPLY_WAIT_EXPIRED } from "./start-outcome";

/**
 * Cierra como fallo terminal un intento colgado que ya no tiene intentos restantes (ver isExhaustedStaleAttempt).
 * Compare-and-set sobre el MISMO intento (estado, número y hora de inicio): si el worker volvió a latir o alguien
 * lo cambió, no toca nada. Libera solo la parte no usada de la reserva; los cobros inciertos siguen retenidos.
 * Lo usan la ruta de render y las páginas (Historial y detalle), para que el estado final no dependa de un botón.
 */
export async function closeExhaustedStaleAttempt(
  service: SupabaseClient,
  row: RenderStartRow & { id: string },
  nowMs: number = Date.now(),
): Promise<"closed" | "not_applicable" | "changed"> {
  if (!isExhaustedStaleAttempt(row, nowMs)) return "not_applicable";
  let query = service.from("video_requests")
    .update({ status: "failed", progress_stage: null, error_message: encodeStoredFailure(EXHAUSTED_ATTEMPT_CLOSED, "retry") })
    .eq("id", row.id).eq("status", "processing").eq("render_attempts", row.render_attempts);
  query = row.render_started_at ? query.eq("render_started_at", row.render_started_at) : query.is("render_started_at", null);
  const closed = await query.select("id");
  if (closed.error) throw closed.error;
  if (!closed.data?.length) return "changed";
  await releaseUnusedJobSupply(service, row.id, row.render_attempts).catch(() => undefined);
  return "closed";
}

/**
 * Long Form colgado (sin latido durante LONG_FORM_HEARTBEAT_STALE_MS) que AÚN tiene intentos: antes solo
 * se mostraba «Reintentar» en la tarjeta mientras la fila seguía «processing» para siempre (en cola sin
 * salida). Se cierra como fallo RECUPERABLE (acción «retry») en cuanto el Historial o el detalle lo leen,
 * sin cron ni secretos. Compare-and-set sobre el MISMO intento y el MISMO latido: si el worker volvió a
 * latir, no toca nada. El reintento reutiliza lo ya pagado (reuse_paid_results); aquí no se cobra nada.
 */
export function isStaleLongFormAttempt(row: RenderStartRow, nowMs: number = Date.now()): boolean {
  return row.mode === "long_form" && row.render_attempts < MAX_RENDER_ATTEMPTS && isRenderStale(row, nowMs);
}

function heartbeat(progress: unknown): string | null {
  const updatedAt = progress && typeof progress === "object" ? (progress as { updatedAt?: unknown }).updatedAt : null;
  return typeof updatedAt === "string" ? updatedAt : null;
}

export async function closeStaleLongFormAttempt(
  service: SupabaseClient,
  row: RenderStartRow & { id: string },
  nowMs: number = Date.now(),
): Promise<"closed" | "not_applicable" | "changed"> {
  if (!isStaleLongFormAttempt(row, nowMs)) return "not_applicable";
  let query = service.from("video_requests")
    .update({ status: "failed", progress_stage: null, long_form_stage: null, long_form_progress: null,
      error_message: encodeStoredFailure(STALE_LONG_FORM_ATTEMPT_CLOSED, "retry") })
    .eq("id", row.id).eq("status", "processing").eq("mode", "long_form").eq("render_attempts", row.render_attempts)
    .is("supply_wait_started_at", null);
  query = row.render_started_at ? query.eq("render_started_at", row.render_started_at) : query.is("render_started_at", null);
  const beat = heartbeat(row.long_form_progress);
  query = beat ? query.eq("long_form_progress->>updatedAt", beat) : query.is("long_form_progress", null);
  const closed = await query.select("id");
  if (closed.error) throw closed.error;
  if (!closed.data?.length) return "changed";
  await releaseUnusedJobSupply(service, row.id, row.render_attempts).catch(() => undefined);
  return "closed";
}

type SupplyWaitRow = RenderStartRow & { id: string; progress_stage?: string | null };

/** Aparcada esperando capacidad (cola de suministro) durante más de SUPPLY_WAIT_MAX_MS. */
export function isExpiredSupplyWait(row: SupplyWaitRow, nowMs: number = Date.now()): boolean {
  if (row.status !== "processing" || row.progress_stage !== "queued" || !row.supply_wait_started_at) return false;
  // Sin intentos restantes, «Reintentar» no existiría: esa fila conserva «Reanudar» (no consume intento).
  if (row.render_attempts >= MAX_RENDER_ATTEMPTS) return false;
  const since = Date.parse(row.supply_wait_started_at);
  return Number.isFinite(since) && nowMs - since > SUPPLY_WAIT_MAX_MS;
}

/**
 * Cierra como fallo recuperable una espera de capacidad vencida. Compare-and-set sobre el MISMO intento y la MISMA
 * espera: si la cola la reanudó (supply_wait_started_at vuelve a null) o cambió de intento, no toca nada. Libera solo
 * la parte no usada de la reserva; los cobros inciertos siguen retenidos.
 */
export async function closeExpiredSupplyWait(
  service: SupabaseClient,
  row: SupplyWaitRow,
  nowMs: number = Date.now(),
): Promise<"closed" | "not_applicable" | "changed"> {
  if (!isExpiredSupplyWait(row, nowMs)) return "not_applicable";
  // Mismo criterio que la cola (supply/queue.ts resumeRow): con una llamada de pago incierta o una concesión privada
  // congelada no se ofrece «Reintentar»; esa solicitud la concilia el dueño. Si el ledger no se puede leer, no se toca.
  const ops = await service.from("pi_paid_operations").select("idempotency_key,status").eq("project_id", row.id);
  if (ops.error) return "changed";
  const rows = (ops.data ?? []) as { idempotency_key: string; status: string }[];
  if (rows.some(op => op.idempotency_key === `owner_form_trial:${row.id}` || op.idempotency_key === `owner_pilot_grant:${row.id}`
    || ["SUBMITTED", "PROVIDER_JOB_RECORDED", "RECONCILIATION_REQUIRED"].includes(op.status))) return "not_applicable";
  const closed = await service.from("video_requests")
    .update({ status: "failed", progress_stage: null, long_form_stage: null, long_form_progress: null,
      error_message: encodeStoredFailure(SUPPLY_WAIT_EXPIRED, "retry"), supply_wait_started_at: null, supply_not_before: null })
    .eq("id", row.id).eq("status", "processing").eq("progress_stage", "queued")
    .eq("render_attempts", row.render_attempts).eq("supply_wait_started_at", row.supply_wait_started_at as string)
    .select("id");
  if (closed.error) throw closed.error;
  if (!closed.data?.length) return "changed";
  await releaseUnusedJobSupply(service, row.id, row.render_attempts).catch(() => undefined);
  return "closed";
}

/** Historial y detalle: el estado final de un intento colgado no depende de abrir una página concreta ni de un botón. */
export async function closeStaleAttempt(
  service: SupabaseClient,
  row: SupplyWaitRow,
  nowMs: number = Date.now(),
): Promise<{ outcome: "closed" | "not_applicable" | "changed"; errorMessage: string | null }> {
  if (isExhaustedStaleAttempt(row, nowMs)) {
    return { outcome: await closeExhaustedStaleAttempt(service, row, nowMs), errorMessage: EXHAUSTED_ATTEMPT_CLOSED };
  }
  if (isStaleLongFormAttempt(row, nowMs)) {
    return { outcome: await closeStaleLongFormAttempt(service, row, nowMs), errorMessage: STALE_LONG_FORM_ATTEMPT_CLOSED };
  }
  if (isExpiredSupplyWait(row, nowMs)) {
    return { outcome: await closeExpiredSupplyWait(service, row, nowMs), errorMessage: SUPPLY_WAIT_EXPIRED };
  }
  return { outcome: "not_applicable", errorMessage: null };
}
