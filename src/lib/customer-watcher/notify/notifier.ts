/**
 * Orquestación del canal WhatsApp (principal) con correo de respaldo. Reutiliza los incidentes que el vigilante
 * ya produjo (issues de GitHub = registro técnico); no vigila nada por su cuenta.
 *
 * Por incidente:  reclamar fila WhatsApp (dedupe + topes en la BD) → enviar plantilla → marcar resultado.
 * Respaldo por correo (fila `email`, también deduplicada) cuando: el tipo no va por WhatsApp, WhatsApp no está
 * configurado, se alcanzó un tope (corrida/día/mes/presupuesto), el envío falló o quedó incierto, o la entrega no se
 * confirmó (delivered/read por webhook) dentro del plazo. El correo lo dispara el job `fallback` con una mención
 * a Hans en el issue/PR (GitHub envía el correo). Nunca se reintenta un WhatsApp ya reclamado.
 */
import type { WhatsAppConfig } from "./config";
import { sendTemplateMessage, type SendDeps } from "./whatsapp";
import { messagePayload, TEMPLATES, type Incident } from "./templates";
import type { DeliveryStore } from "./store";

export type FallbackReason = "kind_disabled" | "wa_not_configured" | "run_cap" | "day_cap" | "month_cap" | "budget" | "send_failed" | "send_uncertain" | "not_confirmed" | "delivery_failed" | "param_invalid" | "notify_failed";
export type FallbackEntry = { incidentKey: string; kind: Incident["kind"]; ref: Incident["ref"]; reason: FallbackReason };
export type NotifyResult = { sent: number; duplicates: number; failed: number; uncertain: number; fallbacks: FallbackEntry[]; codes: string[] };

export async function notifyIncidents(i: { cfg: WhatsAppConfig; store: DeliveryStore; incidents: Incident[]; nowMs: number; deps?: SendDeps;
  /** El job `alert` NO estaba en modo silencioso (issues asignados/mencionados): GitHub ya mandó el correo, así que el
   * respaldo solo se REGISTRA (fila email) y no se vuelve a mencionar a Hans (evita el correo doble). */
  githubAlreadyEmailed?: boolean }): Promise<NotifyResult> {
  const { cfg, store } = i;
  const res: NotifyResult = { sent: 0, duplicates: 0, failed: 0, uncertain: 0, fallbacks: [], codes: [] };
  const caps = { day: cfg.dayCap, month: cfg.monthCap, budgetUsd: cfg.monthBudgetUsd };
  const toEmail = async (inc: Pick<Incident, "key" | "kind" | "ref">, reason: FallbackReason, fromThisRun = true) => {
    const c = await store.claim({ incidentKey: inc.key, channel: "email", kind: inc.kind, ref: inc.ref, template: null, costUsd: 0, caps, timezone: cfg.timezone });
    if (c.claimed && !(fromThisRun && i.githubAlreadyEmailed)) res.fallbacks.push({ incidentKey: inc.key, kind: inc.kind, ref: inc.ref, reason });
  };
  let attemptedThisRun = 0;
  for (const inc of i.incidents) {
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
    const out = await sendTemplateMessage(cfg, payload, i.deps);
    if (out.outcome === "accepted") {
      await store.mark(claim.id, "accepted", { messageId: out.messageId, attempts: out.attempts });
      res.sent++;
    } else {
      await store.mark(claim.id, out.outcome, { errorCode: out.code.slice(0, 64), attempts: out.attempts });
      res.codes.push(out.code);
      if (out.outcome === "failed") { res.failed++; await toEmail(inc, "send_failed"); }
      else { res.uncertain++; await toEmail(inc, "send_uncertain"); }
    }
  }
  // Conciliación: WhatsApp aceptado pero sin «entregado/leído» dentro del plazo, o marcado fallido por el webhook.
  if (cfg.enabled) {
    const cutoff = new Date(i.nowMs - cfg.confirmTimeoutMin * 60_000).toISOString();
    for (const p of await store.unconfirmed(cutoff, 50)) {
      await toEmail({ key: p.incidentKey, kind: p.kind, ref: p.ref }, p.status === "failed" ? "delivery_failed" : p.status === "uncertain" ? "send_uncertain" : "not_confirmed", false);
    }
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
export function fallbackComment(f: FallbackEntry, owner: string): string {
  return `@${owner} aviso por correo (respaldo de WhatsApp) · ${KIND_ES[f.kind]} · INC-${f.incidentKey.slice(0, 8)}: ${REASON_ES[f.reason]}.`;
}

export function parseFallbackFile(x: unknown): FallbackEntry[] {
  if (!Array.isArray(x)) throw new Error("WA_FALLBACK_FILE_INVALID");
  return x.map((e, n) => {
    const f = e as FallbackEntry;
    if (!f || !/^[a-f0-9]{24}$/.test(f.incidentKey) || !(f.kind in TEMPLATES) || !(f.reason in REASON_ES)
      || !f.ref || !["issue", "pull"].includes(f.ref.type) || !Number.isInteger(f.ref.number) || f.ref.number <= 0) throw new Error(`WA_FALLBACK_FILE_INVALID:${n}`);
    return { incidentKey: f.incidentKey, kind: f.kind, ref: { type: f.ref.type, number: f.ref.number }, reason: f.reason };
  });
}
