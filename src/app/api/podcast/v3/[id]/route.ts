import { NextResponse } from "next/server";
import { deleteFailedEpisode, type DeletableRow } from "@/lib/podcast/v3/delete-failed";
import { createServiceClient } from "@/lib/supabase/service";
import { podcastUser } from "@/lib/podcast/auth";
import { studioGenerationEnabled } from "@/lib/podcast/v3/studio";
import { listAccountVoices } from "@/lib/podcast/voices";
import { authorizeAction, episodeAction } from "@/lib/podcast/v3/api";
import { STUDIO_COLUMNS, STUDIO_OPS_TABLE, STUDIO_TABLE, type StudioEpisodeRow } from "@/lib/podcast/v3/store";
import { dispatchPodcastJob } from "@/lib/podcast/video-jobs";
import { studioRecraftBlocker } from "@/lib/podcast/v3/readiness";
import { failureEventFor, recordCustomerFailure } from "@/lib/customer-watcher/record";
import { podcastQuotaFor } from "@/lib/billing/podcast-quota";
import { studioQaPilot } from "@/lib/podcast/v3/qa-pilot";

const BUCKET = "videos";

async function load(service: ReturnType<typeof createServiceClient>, id: string): Promise<StudioEpisodeRow | "missing" | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const { data, error } = await service.from(STUDIO_TABLE).select(STUDIO_COLUMNS).eq("id", id).maybeSingle();
  if (error) return /does not exist|schema cache|42P01|PGRST205/.test(`${error.code} ${error.message}`) ? "missing" : null;
  return data as StudioEpisodeRow | null;
}

/** Estado/progreso del episodio de estudio y enlaces de descarga firmados (solo el dueño). */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await podcastUser();
  if ("error" in user) return NextResponse.json({ error: user.error }, { status: user.status });
  const { id } = await params;
  const service = createServiceClient();
  const row = await load(service, id);
  const out = await episodeAction(user.id, row, async (p, name) => (await service.storage.from(BUCKET).createSignedUrl(p, 3600, { download: name })).data?.signedUrl ?? null,
    // Solo lectura: tipo, estado y horas de las operaciones del episodio (sin importes ni resultados).
    async () => (await service.from(STUDIO_OPS_TABLE).select("provider,op,state,created_at,updated_at").eq("episode_id", id).eq("user_id", user.id).order("created_at", { ascending: false }).limit(500)).data ?? null);
  return NextResponse.json(out.body, { status: out.status });
}

/** Autorización explícita del cargo y despacho del trabajo (paso 10 del asistente). */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await podcastUser();
  if ("error" in user) return NextResponse.json({ error: user.error }, { status: user.status });
  const { id } = await params;
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const service = createServiceClient();
  if (body?.action === "eliminar") {
    // Solo episodios con error: respaldo verificado en Storage privado y sin tocar el historial financiero.
    const out = await deleteFailedEpisode(user.id, id, {
      load: async (x) => { const { data } = await service.from(STUDIO_TABLE).select("*").eq("id", x).eq("user_id", user.id).maybeSingle(); return data as DeletableRow | null; },
      ops: async (x) => { const { data, error } = await service.from("podcast_studio_operations").select("state").eq("episode_id", x); return error || !Array.isArray(data) ? null : data as { state: string }[]; },
      backup: async (path, json) => {
        const { error } = await service.storage.from("videos").upload(path, new Blob([json], { type: "application/json" }), { contentType: "application/json", upsert: true });
        if (error) return false;
        const { data } = await service.storage.from("videos").download(path);
        return !!data && (await data.text()) === json;
      },
      remove: async (x, updatedAt) => { if (typeof updatedAt !== "string") return false; const { data } = await service.from(STUDIO_TABLE).delete().eq("id", x).eq("user_id", user.id).eq("status", "failed").eq("updated_at", updatedAt).select("id"); return (data?.length ?? 0) === 1; },
      archive: async (x) => { const { data } = await service.from(STUDIO_TABLE).update({ archived_at: new Date().toISOString() }).eq("id", x).eq("user_id", user.id).eq("status", "failed").is("archived_at", null).select("id"); return (data?.length ?? 0) === 1; },
    });
    return NextResponse.json(out.body, { status: out.status });
  }
  const out = await authorizeAction({
    userId: user.id, viewer: user, voices: () => listAccountVoices(), enabled: studioGenerationEnabled(user), llm: null,
    insert: async () => null, load: (x) => load(service, x),
    authorize: async (x, usd, quota) => {
      const at = new Date().toISOString();
      const base = { status: "authorized", authorized_usd: usd, authorized_at: at, error: null, updated_at: at };
      const run = (patch: Record<string, unknown>) => service.from(STUDIO_TABLE).update(patch).eq("id", x).eq("user_id", user.id).in("status", ["draft", "failed"]).select("id");
      let { data, error } = await run(quota ? { ...base, billable_minutes: quota.billableMinutes, quota_limit_minutes: quota.limitMinutes } : base);
      // Disparador podcast_studio_quota (propuesta 20261213200100): otra autorización simultánea agotó la cuota.
      if (error && /STUDIO_QUOTA/.test(error.message ?? "")) return "quota";
      // Antes de aplicar esa propuesta las columnas no existen: se autoriza igual (la cuota ya se comprobó arriba).
      if (error && quota && /billable_minutes|quota_limit_minutes|42703|PGRST204/.test(`${error.code ?? ""} ${error.message ?? ""}`)) ({ data, error } = await run(base));
      return !error && (data?.length ?? 0) === 1;
    },
    podcastQuota: () => podcastQuotaFor(service, user, { qaPilot: studioQaPilot(user) }),
    dispatch: (x) => dispatchPodcastJob(x, "studio"),
    recraftBlocker: () => studioRecraftBlocker(service),
    markStale: async (x, startedBefore) => {
      const at = new Date().toISOString();
      const { data } = await service.from(STUDIO_TABLE).update({ status: "failed", error: "La generación se interrumpió. Lo ya pagado se conserva y se reutiliza al reintentar; no se cobra dos veces.", updated_at: at })
        .eq("id", x).eq("user_id", user.id).eq("status", "generating").or(`run_started_at.is.null,run_started_at.lt.${startedBefore}`).select("id");
      if ((data?.length ?? 0) !== 1) return false;
      await service.from("podcast_studio_operations").update({ state: "uncertain", updated_at: at }).eq("episode_id", x).eq("state", "reserved");
      return true;
    },
  }, id, body);
  // Autorizar/generar rechazado: el cliente quedó bloqueado sin trabajo en marcha → evento para el vigilante.
  if (out.status >= 400) await recordCustomerFailure((row) => service.from("customer_failure_events").insert(row), failureEventFor({ userId: user.id, surface: "podcast_v3", action: "authorize", status: out.status, body: out.body }));
  return NextResponse.json(out.body, { status: out.status });
}
