/**
 * Orquestación del canal WhatsApp (principal) con correo de respaldo. Reutiliza los incidentes que el vigilante
 * ya produjo (issues de GitHub = registro técnico); no vigila nada por su cuenta.
 *
 * Por incidente: reclamar fila WhatsApp ('claimed' + arrendamiento; dedupe + topes en la BD) → begin_send ('sending')
 * → enviar plantilla → marcar resultado. Una caída a mitad del envío deja el arrendamiento vencido: notification_reap
 * lo pasa a 'uncertain' (pudo salir) o 'failed' (no salió) y termina en el correo de respaldo, NUNCA en un reenvío.
 *
 * Correo de respaldo (fila `email` 'queued' con su idempotency_key y motivo, registrada ANTES de publicar) cuando: el
 * tipo no va por WhatsApp, falta configuración, se alcanzó un tope, el envío falló, o no hubo confirmación
 * (delivered/read por webhook) dentro de la ventana — incluido el resultado INCIERTO (5xx, timeout, conexión
 * cortada): se espera la ventana porque el webhook puede confirmar que sí llegó. El job `fallback` publica una
 * mención a Hans en el issue/PR (GitHub manda el correo) con un marcador oculto por idempotency_key: re-ejecutar
 * el job o re-entregar el pendiente nunca publica dos veces.
 */
import type { WhatsAppConfig } from "./config";
import { sendTemplateMessage, type SendDeps } from "./whatsapp";
import { messagePayload, TEMPLATES, type Incident } from "./templates";
import { EMAIL_REDELIVERY_MS, idempotencyKeyFor, type DeliveryStore, type PendingFallback } from "./store";

export type FallbackReason = "kind_disabled" | "wa_not_configured" | "run_cap" | "day_cap" | "month_cap" | "budget" | "send_failed" | "send_uncertain" | "not_confirmed" | "delivery_failed" | "param_invalid" | "notify_failed";
export type FallbackEntry = { incidentKey: string; kind: Incident["kind"]; ref: Incident["ref"]; reason: FallbackReason; idempotencyKey: string };
export type NotifyResult = {
  sent: number; duplicates: number; failed: number; uncertain: number;
  /** Correos reclamados en ESTA corrida. */ fallbacks: FallbackEntry[];
  /** Correos 'queued' de corridas anteriores (≤ 24 h) que se vuelven a entregar al job fallback (deduplica con marcador). */ redeliver: FallbackEntry[];
  codes: string[]; replayed: number; reaped: number;
};

const reasonFor = (p: PendingFallback): FallbackReason =>
  p.status === "failed" ? "delivery_failed" : ["uncertain", "claimed", "sending"].includes(p.status) ? "send_uncertain" : "not_confirmed";

export async function notifyIncidents(i: { cfg: WhatsAppConfig; store: DeliveryStore; incidents: Incident[]; nowMs: number; deps?: SendDeps;
  /** El job `alert` NO estaba en modo silencioso (issues asignados/mencionados): GitHub ya mandó el correo, así que el
   * respaldo solo se REGISTRA (fila email 'suppressed') y no se vuelve a mencionar a Hans (evita el correo doble). */
  githubAlreadyEmailed?: boolean }): Promise<NotifyResult> {
  const { cfg, store } = i;
  const res: NotifyResult = { sent: 0, duplicates: 0, failed: 0, uncertain: 0, fallbacks: [], redeliver: [], codes: [], replayed: 0, reaped: 0 };
  const caps = { day: cfg.dayCap, month: cfg.monthCap, budgetUsd: cfg.monthBudgetUsd };
  const toEmail = async (inc: Pick<Incident, "key" | "kind" | "ref">, reason: FallbackReason, fromThisRun = true) => {
    const suppressed = fromThisRun && i.githubAlreadyEmailed === true;
    const c = await store.claim({ incidentKey: inc.key, channel: "email", kind: inc.kind, ref: inc.ref, template: null, costUsd: 0, caps, timezone: cfg.timezone, fallbackReason: reason, suppressed });
    if (c.claimed && !suppressed) res.fallbacks.push({ incidentKey: inc.key, kind: inc.kind, ref: inc.ref, reason, idempotencyKey: c.idempotencyKey });
  };
  if (cfg.enabled) {
    // Recuperación: eventos del webhook pendientes (huérfanos / caída de Supabase) y arrendamientos vencidos.
    res.replayed = await store.replayInbox(200);
    res.reaped = await store.reap();
  }
  let attemptedThisRun = 0;
  let storeBroken = false;
  for (const inc of i.incidents) {
    // Tras un fallo de la BD justo después de llamar a Meta no se envía ningún WhatsApp más en esta corrida, pero los
    // incidentes restantes NO se pierden: van a correo (fila email). Si la BD sigue caída, toEmail lanza → notify falla
    // y el job fallback usa el respaldo completo de incidents.json (misma clave determinista, sin duplicar).
    if (storeBroken) { await toEmail(inc, "notify_failed"); continue; }
    if (!cfg.usable) { await toEmail(inc, "wa_not_configured"); continue; }
    if (!cfg.kinds.has(inc.kind)) { await toEmail(inc, "kind_disabled"); continue; }
    if (attemptedThisRun >= cfg.perRunCap) { await toEmail(inc, "run_cap"); continue; }
    // Tope de presupuesto también en código (además de la BD): un precio mayor al presupuesto nunca envía.
    if (cfg.pricePerMessageUsd > cfg.monthBudgetUsd) { await toEmail(inc, "budget"); continue; }
    let payload: unknown;
    try { payload = messagePayload(inc, cfg.recipient, "atv-000000000000000000000000"); } catch { await toEmail(inc, "param_invalid"); continue; }
    const claim = await store.claim({ incidentKey: inc.key, channel: "whatsapp", kind: inc.kind, ref: inc.ref, template: TEMPLATES[inc.kind].name, costUsd: cfg.pricePerMessageUsd, caps, timezone: cfg.timezone });
    if (!claim.claimed) {
      if (claim.reason === "duplicate") { res.duplicates++; continue; }
      await toEmail(inc, claim.reason); continue;
    }
    attemptedThisRun++;
    payload = messagePayload(inc, cfg.recipient, claim.idempotencyKey);
    // claimed → sending justo antes de llamar a Meta; si el arrendamiento ya venció no se llama (reap → correo).
    if (!(await store.beginSend(claim.id))) { res.codes.push("BEGIN_SEND_REFUSED"); continue; }
    const out = await sendTemplateMessage(cfg, payload, i.deps);
    let marked: "ok" | "conflict";
    try {
      marked = out.outcome === "accepted"
        ? await store.mark(claim.id, "accepted", { messageId: out.messageId, attempts: out.attempts })
        : await store.mark(claim.id, out.outcome, { errorCode: out.code.slice(0, 64), attempts: out.attempts });
    } catch {
      // La BD cayó DESPUÉS de llamar a Meta: la fila queda 'sending' con arrendamiento → reap → uncertain → correo tras
      // la ventana (o el webhook la confirma por biz_opaque_callback_data). No se envía nada más en esta corrida.
      res.uncertain++; res.codes.push("MARK_STORE_ERROR"); storeBroken = true; continue;
    }
    if (out.outcome === "accepted") {
      if (marked === "ok") res.sent++; else { res.uncertain++; res.codes.push("MARK_CONFLICT"); }
    } else {
      res.codes.push(out.code);
      if (out.outcome === "failed") { res.failed++; await toEmail(inc, "send_failed"); }
      else res.uncertain++; // F7: incierto = esperar confirmación del webhook; el correo sale en la conciliación.
    }
  }
  if (cfg.enabled) {
    // Conciliación: fallido (inmediato) o sin «entregado/leído» dentro de la ventana (incluye inciertos y vencidos).
    const cutoff = new Date(i.nowMs - cfg.confirmTimeoutMin * 60_000).toISOString();
    for (const p of await store.unconfirmed(cutoff, 50)) await toEmail({ key: p.incidentKey, kind: p.kind, ref: p.ref }, reasonFor(p), false);
  }
  // Re-entrega en rotación de correos aún no confirmados como publicados (p. ej. la corrida anterior cayó después de
  // reclamarlos y antes de publicarlos). Los de esta corrida también pasan por emailPending para avanzar la rotación.
  const fresh = new Set(res.fallbacks.map(f => f.idempotencyKey));
  for (const e of await store.emailPending(new Date(i.nowMs - EMAIL_REDELIVERY_MS).toISOString(), 200)) {
    if (fresh.has(e.idempotencyKey) || !(e.reason in REASON_ES)) continue;
    res.redeliver.push({ incidentKey: e.incidentKey, kind: e.kind, ref: e.ref, reason: e.reason as FallbackReason, idempotencyKey: e.idempotencyKey });
  }
  return res;
}

const REASON_ES: Record<FallbackReason, string> = {
  kind_disabled: "este tipo de aviso no está activado para WhatsApp",
  wa_not_configured: "WhatsApp está encendido pero le falta configuración",
  run_cap: "se alcanzó el máximo de WhatsApp por revisión",
  day_cap: "se alcanzó el máximo diario de WhatsApp",
  month_cap: "se alcanzó el máximo mensual de WhatsApp",
  budget: "se alcanzó el presupuesto mensual de WhatsApp",
  send_failed: "el envío por WhatsApp falló",
  send_uncertain: "no se pudo confirmar si WhatsApp aceptó el mensaje",
  not_confirmed: "WhatsApp no confirmó la entrega a tiempo",
  delivery_failed: "WhatsApp reportó que el mensaje no se entregó",
  param_invalid: "el aviso no pasó la validación de privacidad para WhatsApp",
  notify_failed: "el paso de WhatsApp de esta revisión falló (revisa el run)",
};
const KIND_ES: Record<Incident["kind"], string> = {
  customer_failure: "falla de cliente", critical_balance: "saldo crítico", abnormal_spend: "gasto anormal",
  proposed_fix: "solución propuesta", incident_resolved: "incidente resuelto",
};

/** Comentario de respaldo: la mención hace que GitHub le mande el correo a Hans. Sin datos del cliente. */
export function fallbackComment(f: Omit<FallbackEntry, "idempotencyKey">, owner: string): string {
  return `@${owner} aviso por correo (respaldo de WhatsApp) · ${KIND_ES[f.kind]} · INC-${f.incidentKey.slice(0, 8)}: ${REASON_ES[f.reason]}.`;
}
/** Marcador oculto (no visible en GitHub ni en el correo) que hace idempotente la publicación del respaldo. */
export const fallbackMarker = (idempotencyKey: string) => `<!-- atv-fallback:${idempotencyKey} -->`;

export function parseFallbackFile(x: unknown): FallbackEntry[] {
  if (!Array.isArray(x)) throw new Error("WA_FALLBACK_FILE_INVALID");
  return x.map((e, n) => {
    const f = e as Omit<FallbackEntry, "idempotencyKey"> & { idempotencyKey?: string };
    if (!f || !/^[a-f0-9]{24}$/.test(f.incidentKey) || !(f.kind in TEMPLATES) || !(f.reason in REASON_ES)
      || !f.ref || !["issue", "pull"].includes(f.ref.type) || !Number.isInteger(f.ref.number) || f.ref.number <= 0) throw new Error(`WA_FALLBACK_FILE_INVALID:${n}`);
    // Sin clave (formato anterior) = la misma fórmula determinista de la fila email en la BD.
    const idempotencyKey = f.idempotencyKey ?? idempotencyKeyFor(f.incidentKey, "email", f.kind);
    if (!/^atv-[a-f0-9]{24}$/.test(idempotencyKey)) throw new Error(`WA_FALLBACK_FILE_INVALID:${n}`);
    return { incidentKey: f.incidentKey, kind: f.kind, ref: { type: f.ref.type, number: f.ref.number }, reason: f.reason, idempotencyKey };
  });
}
