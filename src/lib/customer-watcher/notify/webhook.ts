/**
 * Webhook de estados de WhatsApp (confirmación de entrega). Lógica pura: la ruta Next.js
 * `src/app/api/webhooks/whatsapp/route.ts` solo la envuelve.
 *
 *  GET  — verificación de suscripción de Meta: hub.mode=subscribe + hub.verify_token == WHATSAPP_VERIFY_TOKEN
 *         → responde hub.challenge (texto). Cualquier otra cosa → 403.
 *  POST — autenticado con X-Hub-Signature-256 = "sha256=" + HMAC-SHA256(cuerpo CRUDO, WHATSAPP_APP_SECRET),
 *         comparación en tiempo constante. Firma ausente/incorrecta → 401 sin procesar nada.
 *         Solo se leen `statuses` (sent/delivered/read/failed) del número propio; los mensajes entrantes se ignoran
 *         (no se guardan: podrían traer datos personales). Nunca se registra el número del destinatario.
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { INGEST_ZERO, type IngestResult, type WebhookUpdate } from "./store";

export type WebhookEnv = { WHATSAPP_VERIFY_TOKEN?: string; WHATSAPP_APP_SECRET?: string; WHATSAPP_PHONE_NUMBER_ID?: string };
export type HttpResult = { status: number; body: string; contentType: "text/plain" | "application/json" };
const text = (status: number, body: string): HttpResult => ({ status, body, contentType: "text/plain" });
const json = (status: number, body: unknown): HttpResult => ({ status, body: JSON.stringify(body), contentType: "application/json" });

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a, "utf8"), y = Buffer.from(b, "utf8");
  return x.length === y.length && timingSafeEqual(x, y);
}

export function verifySubscription(params: URLSearchParams, env: WebhookEnv): HttpResult {
  const token = (env.WHATSAPP_VERIFY_TOKEN ?? "").trim();
  if (!token) return text(404, "not found");
  const challenge = params.get("hub.challenge") ?? "";
  if (params.get("hub.mode") !== "subscribe" || !safeEqual(params.get("hub.verify_token") ?? "", token) || !/^[A-Za-z0-9_-]{1,128}$/.test(challenge)) return text(403, "forbidden");
  return text(200, challenge);
}

export function verifySignature(rawBody: string | Buffer, header: string | null, appSecret: string): boolean {
  if (!appSecret || !header || !/^sha256=[a-f0-9]{64}$/i.test(header.trim())) return false;
  const expected = "sha256=" + createHmac("sha256", appSecret).update(rawBody).digest("hex");
  return safeEqual(header.trim().toLowerCase(), expected);
}

const STATUS = new Set(["sent", "delivered", "read", "failed"]);
const MSG_ID = /^[A-Za-z0-9._=:+/-]{8,200}$/;
const IDEM = /^atv-[a-f0-9]{24}$/;

/** Solo estados del número configurado: sin phoneNumberId o sin metadata.phone_number_id no se acepta nada (F6). */
export function parseStatuses(payload: unknown, phoneNumberId: string): WebhookUpdate[] {
  const p = payload as { object?: string; entry?: { changes?: { field?: string; value?: { metadata?: { phone_number_id?: string }; statuses?: unknown[] } }[] }[] };
  if (!p || p.object !== "whatsapp_business_account" || !Array.isArray(p.entry) || typeof phoneNumberId !== "string" || !/^\d{5,32}$/.test(phoneNumberId)) return [];
  const out: WebhookUpdate[] = [];
  for (const e of p.entry) for (const c of e?.changes ?? []) {
    if (c?.field !== "messages") continue;
    const v = c.value;
    if (v?.metadata?.phone_number_id !== phoneNumberId) continue; // otro número del mismo WABA, o sin metadata: falla cerrado
    for (const s of (v?.statuses ?? []) as { id?: unknown; status?: unknown; timestamp?: unknown; biz_opaque_callback_data?: unknown; errors?: { code?: unknown }[] }[]) {
      if (typeof s?.id !== "string" || !MSG_ID.test(s.id) || typeof s.status !== "string" || !STATUS.has(s.status)) continue;
      const ts = Number(s.timestamp);
      const code = s.errors?.[0]?.code;
      out.push({
        messageId: s.id, status: s.status as WebhookUpdate["status"],
        idempotencyKey: typeof s.biz_opaque_callback_data === "string" && IDEM.test(s.biz_opaque_callback_data) ? s.biz_opaque_callback_data : null,
        at: new Date(Number.isFinite(ts) && ts > 0 ? ts * 1000 : Date.now()).toISOString(),
        errorCode: s.status === "failed" ? `META_${typeof code === "number" ? code : "unknown"}` : null,
      });
    }
  }
  return out;
}

/** Estados por llamada a la bandeja (whatsapp_webhook_ingest acepta hasta 5000). */
export const INGEST_CHUNK = 500;

export type Ingest = (updates: WebhookUpdate[], bodySha256: string) => Promise<IngestResult>;

/**
 * `rawBody` son los BYTES crudos tal como llegaron (la firma se calcula sobre ellos, antes de cualquier JSON.parse).
 * Bandeja durable (Codex #429 F1): tras validar firma y número, TODOS los estados se guardan en
 * `whatsapp_webhook_events` (idempotente por sha256(wamid:estado)) ANTES de responder 200. Si no se pudo guardar
 * (Supabase caído, migración ausente, respuesta inesperada) responde 503: Meta reintenta la entrega hasta 7 días y
 * la reentrega es idempotente. Aplicar el estado es aparte (en línea, mejor esfuerzo; lo pendiente lo reaplica
 * whatsapp_inbox_replay desde el job notify), así un fallo al aplicar no pierde el evento.
 * Fail-closed (F6): sin WHATSAPP_APP_SECRET o sin WHATSAPP_PHONE_NUMBER_ID → 404.
 */
export async function handleWebhookPost(rawBody: string | Buffer, signatureHeader: string | null, env: WebhookEnv, ingest: Ingest): Promise<HttpResult> {
  const secret = (env.WHATSAPP_APP_SECRET ?? "").trim();
  const phone = (env.WHATSAPP_PHONE_NUMBER_ID ?? "").trim();
  if (!secret || !/^\d{5,32}$/.test(phone)) return text(404, "not found");
  if (rawBody.length > 1_000_000) return text(413, "too large");
  if (!verifySignature(rawBody, signatureHeader, secret)) return text(401, "invalid signature");
  let payload: unknown;
  try { payload = JSON.parse(typeof rawBody === "string" ? rawBody : rawBody.toString("utf8")); } catch { return text(400, "bad json"); }
  const updates = parseStatuses(payload, phone);
  if (updates.length === 0) return json(200, { received: 0, ...INGEST_ZERO });
  const sha = createHash("sha256").update(rawBody).digest("hex");
  const total = { ...INGEST_ZERO };
  try {
    for (let i = 0; i < updates.length; i += INGEST_CHUNK) {
      const r = await ingest(updates.slice(i, i + INGEST_CHUNK), sha);
      for (const k of Object.keys(total) as (keyof IngestResult)[]) total[k] += r[k];
    }
  } catch {
    // No se pudo GUARDAR: respuesta reintentable. Sin detalles en la respuesta ni en el log.
    return { status: 503, body: "retry", contentType: "text/plain" };
  }
  return json(200, { received: updates.length, ...total });
}
