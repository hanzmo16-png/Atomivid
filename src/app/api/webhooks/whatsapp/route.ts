import { NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { handleWebhookPost, verifySubscription, type HttpResult } from "@/lib/customer-watcher/notify/webhook";
import { parseIngestResult, toIngestEvents, type WebhookUpdate } from "@/lib/customer-watcher/notify/store";

/**
 * Webhook de la WhatsApp Business Cloud API (confirmación de entrega del vigilante).
 * GET = verificación de suscripción (hub.challenge); POST = estados firmados con X-Hub-Signature-256.
 * Sin WHATSAPP_VERIFY_TOKEN / WHATSAPP_APP_SECRET / WHATSAPP_PHONE_NUMBER_ID responde 404 (inerte hasta que Hans lo active).
 * Cada estado se guarda en la bandeja durable antes del 200; si no se puede guardar, 503 (Meta reintenta).
 * La lógica vive en src/lib/customer-watcher/notify/webhook.ts (probada sin Next.js ni Supabase reales).
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const env = () => ({ WHATSAPP_VERIFY_TOKEN: process.env.WHATSAPP_VERIFY_TOKEN, WHATSAPP_APP_SECRET: process.env.WHATSAPP_APP_SECRET, WHATSAPP_PHONE_NUMBER_ID: process.env.WHATSAPP_PHONE_NUMBER_ID });
const out = (r: HttpResult) => new NextResponse(r.body, { status: r.status, headers: { "content-type": r.contentType, "cache-control": "no-store" } });

export async function GET(request: Request) {
  return out(verifySubscription(new URL(request.url).searchParams, env()));
}

export async function POST(request: Request) {
  // Bytes crudos ANTES de cualquier JSON.parse: la firma de Meta se calcula sobre ellos (no sobre una re-serialización).
  const raw = Buffer.from(await request.arrayBuffer());
  try {
    return out(await handleWebhookPost(raw, request.headers.get("x-hub-signature-256"), env(), async (updates: WebhookUpdate[], bodySha256: string) => {
      // Bandeja durable: guarda (idempotente) y aplica en línea; si falla, handleWebhookPost responde 503 → Meta reintenta.
      const { data, error } = await createServiceClient().rpc("whatsapp_webhook_ingest", { p_events: toIngestEvents(updates), p_body_sha256: bodySha256 });
      if (error) throw new Error("WA_WEBHOOK_STORE");
      return parseIngestResult(data);
    }));
  } catch {
    // 503 → Meta reintenta la entrega del webhook más tarde. Sin detalles en la respuesta ni en el log.
    return out({ status: 503, body: "retry", contentType: "text/plain" });
  }
}
