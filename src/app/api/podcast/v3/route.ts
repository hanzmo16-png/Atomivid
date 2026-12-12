import { NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { podcastUser } from "@/lib/podcast/auth";
import { listAccountVoices } from "@/lib/podcast/voices";
import { studioAction } from "@/lib/podcast/v3/api";
import { realLlmReplay, realLlmStep, STUDIO_SCRIPT_PROJECT_PREFIX } from "@/lib/podcast/v3/adapters";
import { STUDIO_TABLE } from "@/lib/podcast/v3/store";
import { dispatchPodcastJob } from "@/lib/podcast/video-jobs";
import { heygenToday, studioRecraftBlocker } from "@/lib/podcast/v3/readiness";
import { studioGenerationEnabled } from "@/lib/podcast/v3/studio";
import { failureEventFor, recordCustomerFailure } from "@/lib/customer-watcher/record";

// Cada petición hace como mucho UNA llamada al modelo (escaleta o un bloque de ~10 min, 40–90 s); 300 s como las demás
// rutas largas del proyecto deja margen ante un proveedor lento.
export const maxDuration = 300;

/** Podcast 3.0: guion (plantilla o LLM), estimación y creación de borrador. Ninguna acción genera medios ni cobra. */
export async function POST(request: Request) {
  const user = await podcastUser();
  if ("error" in user) return NextResponse.json({ error: user.error }, { status: user.status });
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  // Incidente 2026-12-12: un Error dentro de la estimación salía como 500 SIN cuerpo y la pantalla solo podía decir
  // «No se pudo completar la acción». Cualquier fallo no previsto responde ahora JSON con código y mensaje claros, y todo
  // rechazo que bloquea al cliente queda registrado para el vigilante (no había fila de trabajo que vigilar).
  let status = 500, out: Record<string, unknown>;
  try { const r = await handlePost(user, body); status = r.status; out = r.body; }
  catch (e) {
    console.error("podcast-studio v3", { code: "ERROR_INTERNO", name: String((e as Error)?.name ?? "").slice(0, 40), message: String((e as Error)?.message ?? "").slice(0, 160) });
    out = { error: "Ocurrió un error interno al preparar el episodio (quedó registrado). No se hizo ningún cargo; vuelve a intentarlo en un momento.", code: "ERROR_INTERNO", recoverable: true };
  }
  if (status >= 400) await recordCustomerFailure((row) => createServiceClient().from("customer_failure_events").insert(row), failureEventFor({ userId: user.id, surface: "podcast_v3", action: body?.action, status, body: out }));
  return NextResponse.json(out, { status });
}

async function handlePost(user: Exclude<Awaited<ReturnType<typeof podcastUser>>, { error: string }>, body: Record<string, unknown> | null): Promise<{ status: number; body: Record<string, unknown> }> {
  const service = createServiceClient();
  // Con el estudio apagado no se emiten URLs de subida ni se usa el LLM de pago (solo plantilla y estimación gratuitas).
  if (body?.action === "photo-ticket" && !studioGenerationEnabled(user)) return { status: 503, body: { error: "La subida de fotos para avatares se activa con el estudio (pendiente de autorización).", code: "ESTUDIO_APAGADO" } };
  if (body?.action === "photo-ticket") {
    // Foto para crear un avatar: solo JPEG/PNG ≤ 10 MB, en la carpeta del propio usuario. El consentimiento se registra en la especificación.
    if (!["image/jpeg", "image/png"].includes(String(body.mime)) || !(Number(body.size) > 0 && Number(body.size) <= 10 * 1024 * 1024)) return { status: 400, body: { error: "Sube una foto JPG o PNG de hasta 10 MB.", code: "FOTO_INVALIDA" } };
    const path = `${user.id}/podcast-studio/photos/${crypto.randomUUID()}.${body.mime === "image/png" ? "png" : "jpg"}`;
    const { data, error } = await service.storage.from("videos").createSignedUploadUrl(path);
    return error || !data ? { status: 500, body: { error: "No se pudo preparar la subida.", code: "SUBIDA_FALLO" } } : { status: 200, body: { path, token: data.token } };
  }
  const out = await studioAction({
    userId: user.id, viewer: user, voices: () => listAccountVoices(), enabled: studioGenerationEnabled(user),
    // El LLM solo se usa si el dueño lo habilita (PODCAST_V3_LLM=1): pasa por el libro de gastos de Anthropic. El guion se
    // escribe por pasos (escaleta + bloques de ~10 min), uno por petición: cada paso cabe holgadamente en maxDuration.
    llm: null,
    llmStep: studioGenerationEnabled(user) && process.env.PODCAST_V3_LLM === "1" ? (jobId) => realLlmStep(user.id, jobId) : null,
    llmReplay: studioGenerationEnabled(user) && process.env.PODCAST_V3_LLM === "1" ? (jobId) => realLlmReplay(user.id, jobId) : null,
    supplyPolicy: async () => {
      const { data } = await service.from("pi_supply_policies").select("max_daily_calls,timezone,daily_cap_usd,monthly_cap_usd").eq("provider", "anthropic").maybeSingle();
      return data ? { maxDailyCalls: Number(data.max_daily_calls), timezone: String(data.timezone), dailyCapUsd: Number(data.daily_cap_usd), monthlyCapUsd: Number(data.monthly_cap_usd) } : null;
    },
    // Gasto de guion con IA de esta persona en 24 h: llamadas admitidas (enviadas, sin confirmar o liquidadas).
    scriptSpend: async () => {
      const { data, error } = await service.from("pi_paid_operations").select("reserved_usd, committed_usd").like("project_id", `${STUDIO_SCRIPT_PROJECT_PREFIX}${user.id}:%`)
        .gte("created_at", new Date(Date.now() - 24 * 3600_000).toISOString()).in("status", ["SUBMITTED", "PROVIDER_JOB_RECORDED", "RECONCILIATION_REQUIRED", "COMMITTED"]);
      if (error || !Array.isArray(data)) throw new Error("ledger");
      return data.reduce((n, o) => n + Math.max(Number(o.reserved_usd) || 0, Number(o.committed_usd) || 0), 0);
    },
    insert: async (row) => {
      const { data, error } = await service.from(STUDIO_TABLE).insert(row).select("id,estimate").single();
      if (error?.code === "23505" && typeof row.id === "string") {
        // Primary-key winner is committed before PostgreSQL reports the conflict. Never upsert/overwrite its spec.
        const winner = await service.from(STUDIO_TABLE).select("id,estimate").eq("id", row.id).eq("user_id", user.id).maybeSingle();
        const key = (row.estimate as { idempotency_key?: string })?.idempotency_key;
        if (!winner.error && winner.data && winner.data.estimate?.idempotency_key === key) return { id: String(winner.data.id), estimate: winner.data.estimate, reused: true };
        return null; // unreadable or different owner/key: fail closed, no second random episode
      }
      if (error) return /does not exist|schema cache|42P01|PGRST205/.test(`${error.code} ${error.message}`) ? "missing" : null;
      return data as { id: string; estimate?: unknown };
    },
    ownsAvatar: async (id) => { if (!/^[0-9a-f-]{36}$/i.test(id)) return false; const { data } = await service.from("avatars").select("id").eq("id", id).eq("user_id", user.id).eq("status", "ready").maybeSingle(); return !!data; },
    findByIdempotencyKey: async (key) => {
      const { data, error } = await service.from(STUDIO_TABLE).select("id, estimate").eq("user_id", user.id).eq("estimate->>idempotency_key", key)
        .order("created_at", { ascending: true }).limit(1).maybeSingle();
      if (error) throw new Error("EPISODE_IDEMPOTENCY_READ_FAILED");
      return !data ? null : { id: String((data as { id: string }).id), estimate: (data as { estimate?: unknown }).estimate };
    },
    load: async () => null, authorize: async () => false, dispatch: (id) => dispatchPodcastJob(id, "studio"),
    recraftBlocker: () => studioRecraftBlocker(service),
    heygenToday: () => heygenToday(service),
  }, body);
  return { status: out.status, body: out.body };
}

/**
 * Cuenta con sesión, solo lectura (GET): el asistente aísla por cuenta sus borradores locales en un navegador compartido.
 * Sin efectos: no crea, no cobra, no llama a ningún proveedor.
 */
export async function GET() {
  const user = await podcastUser();
  if ("error" in user) return NextResponse.json({ error: user.error }, { status: user.status });
  return NextResponse.json({ ownerId: user.id }, { headers: { "cache-control": "no-store" } });
}
