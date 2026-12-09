/**
 * Plantillas de WhatsApp (categoría UTILITY, idioma es_MX) que se envían para aprobación de Meta.
 * Los mensajes iniciados por la empresa SOLO pueden usar plantillas aprobadas: aquí no hay texto libre.
 *
 * Privacidad (repo público, teléfono personal): cada parámetro pasa por una lista blanca estricta. Nunca viajan
 * correos, nombres, temas, prompts ni guiones: solo id del incidente, categoría, id corto del trabajo y el enlace
 * al issue/PR de GitHub (registro técnico).
 */
import { createHash } from "node:crypto";
import type { IncidentKind } from "./config";

export type Incident = {
  /** 24 hex, estable por incidente (deduplicación persistente). */
  key: string;
  kind: IncidentKind;
  ref: { type: "issue" | "pull"; number: number };
  /** Categoría legible (tabla, proveedor, origen). */
  category: string;
  /** Detalle corto y seguro (id corto del trabajo, nivel, PR…). */
  detail: string;
};

export const REPO_URL = "https://github.com/hanzmo16-png/Atomivid";
export const LANGUAGE = "es_MX";

export type TemplateDef = { name: string; kind: IncidentKind; category: "UTILITY"; params: readonly [string, string, string, string]; text: string };

/** Texto EXACTO a registrar en WhatsApp Manager. {{1}} id incidente, {{2}} categoría, {{3}} detalle, {{4}} enlace. */
export const TEMPLATES: Record<IncidentKind, TemplateDef> = {
  customer_failure: {
    name: "atomivid_falla_cliente", kind: "customer_failure", category: "UTILITY", params: ["incidente", "categoria", "trabajo", "enlace"],
    text: "Alerta de Atomivid: un cliente tuvo una falla.\nIncidente: {{1}}\nCategoría: {{2}}\nTrabajo: {{3}}\nRegistro técnico: {{4}}\nEste aviso no incluye datos del cliente.",
  },
  critical_balance: {
    name: "atomivid_saldo_critico", kind: "critical_balance", category: "UTILITY", params: ["incidente", "proveedor", "nivel", "enlace"],
    text: "Alerta de Atomivid: saldo crítico de un proveedor.\nIncidente: {{1}}\nProveedor: {{2}}\nNivel: {{3}}\nRegistro técnico: {{4}}\nNo se recarga nada sin tu autorización.",
  },
  abnormal_spend: {
    name: "atomivid_gasto_anormal", kind: "abnormal_spend", category: "UTILITY", params: ["incidente", "origen", "detalle", "enlace"],
    text: "Alerta de Atomivid: se detectó un gasto anormal.\nIncidente: {{1}}\nOrigen: {{2}}\nDetalle: {{3}}\nRegistro técnico: {{4}}\nRevísalo antes de autorizar más gasto.",
  },
  proposed_fix: {
    name: "atomivid_solucion_propuesta", kind: "proposed_fix", category: "UTILITY", params: ["incidente", "origen", "propuesta", "enlace"],
    text: "Atomivid: hay una solución propuesta lista para revisar.\nIncidente: {{1}}\nOrigen: {{2}}\nPropuesta: {{3}}\nRevisión: {{4}}\nNada se une sin tu autorización.",
  },
  incident_resolved: {
    name: "atomivid_incidente_resuelto", kind: "incident_resolved", category: "UTILITY", params: ["incidente", "categoria", "cierre", "enlace"],
    text: "Atomivid: un incidente quedó resuelto.\nIncidente: {{1}}\nCategoría: {{2}}\nCierre: {{3}}\nRegistro técnico: {{4}}\nNo necesitas hacer nada.",
  },
};

const SAFE_TEXT = /^[A-Za-z0-9ÁÉÍÓÚÜÑáéíóúüñ .,:#()/_+-]{1,60}$/;
const SAFE_LINK = /^https:\/\/github\.com\/hanzmo16-png\/Atomivid\/(issues|pull)\/\d{1,7}$/;
const KEY = /^[a-f0-9]{24}$/;

export function incidentKey(kind: IncidentKind, sourceId: string): string {
  return createHash("sha256").update(`${kind}:${sourceId}`).digest("hex").slice(0, 24);
}

export function refUrl(ref: Incident["ref"]): string {
  return `${REPO_URL}/${ref.type === "pull" ? "pull" : "issues"}/${ref.number}`;
}

/** Valida y arma los 4 parámetros. Lanza si algo no es seguro (nunca se envía un parámetro dudoso). */
export function templateParams(i: Incident): string[] {
  if (!KEY.test(i.key)) throw new Error("WA_PARAM_INVALID:key");
  if (!Number.isInteger(i.ref.number) || i.ref.number <= 0) throw new Error("WA_PARAM_INVALID:ref");
  const params = [`INC-${i.key.slice(0, 8)}`, i.category.trim(), i.detail.trim(), refUrl(i.ref)];
  params.slice(0, 3).forEach((p, n) => { if (!SAFE_TEXT.test(p) || /\s{4,}/.test(p) || /:\/\/|www\./i.test(p) || (p.match(/\d/g) ?? []).length >= 10) throw new Error(`WA_PARAM_INVALID:${n + 1}`); });
  if (!SAFE_LINK.test(params[3])) throw new Error("WA_PARAM_INVALID:4");
  return params;
}

/** Cuerpo JSON del POST /{phone-number-id}/messages (Cloud API). `biz_opaque_callback_data` vuelve en los webhooks
 * de estado: así la confirmación se asocia al registro aunque el id de Meta no se hubiera guardado. */
export function messagePayload(i: Incident, to: string, idempotencyKey: string) {
  const t = TEMPLATES[i.kind];
  return {
    messaging_product: "whatsapp", recipient_type: "individual", to, type: "template",
    template: { name: t.name, language: { code: LANGUAGE }, components: [{ type: "body", parameters: templateParams(i).map(text => ({ type: "text", text })) }] },
    biz_opaque_callback_data: idempotencyKey,
  };
}

/** Render local (pruebas y documentación): lo que Hans vería en el teléfono. */
export function renderTemplate(i: Incident): string {
  const p = templateParams(i);
  return TEMPLATES[i.kind].text.replace(/\{\{(\d)\}\}/g, (_, n) => p[Number(n) - 1]);
}
