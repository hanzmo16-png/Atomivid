/**
 * Entrega idempotente al propietario en atomicvid.app/dashboard/videos/<id>.
 *
 * ZERO paid API calls (USD 0.00). ZERO renders. ZERO triggers automáticos.
 * Nunca imprime emails, tokens, claves ni URLs firmadas en logs o artifacts.
 *
 * Targets soportados vía `CU_DELIVERY_TARGET`:
 *   - "long-form-a" (default): Producción A (Las civilizaciones antes de la humanidad)
 *   - "extraterrestres-01":    Opción B (¿Y si los extraterrestres diseñaron a la humanidad?)
 */
import { createClient } from "@supabase/supabase-js";
import { youtubeMetadataPath } from "../src/lib/delivery/youtube-package";
import { outputStateObjectPath } from "../src/lib/video/long-form/delivered-duration";
import { canonicalSubtitlePath } from "../src/lib/video/long-form/packaging";

const BUCKET = "videos";
const KNOWN_OWNER_REQUEST_ID = "2039d475-ab8a-496d-9d4d-51d48f1dc044";

type TargetConfig = {
  requestId: string;
  prefix: string;
  mp4Path: string;
  fallbackTitle: string;
  fallbackDurationSec: number;
};

const TARGETS: Record<string, TargetConfig> = {
  "long-form-a": {
    requestId: "c1a0000a-0000-4000-8000-000000002026",
    prefix: "cinema-ultra-cert/long-form-a",
    mp4Path: "cinema-ultra-cert/long-form-a/final/youtube-long-form-cinema-ultra.mp4",
    fallbackTitle: "Las civilizaciones que pudieron existir antes de la humanidad: ¿qué huellas encontraríamos?",
    fallbackDurationSec: 1346,
  },
  "long-form-a-v2": {
    requestId: "c1a0000c-0000-4000-8000-000000002026",
    prefix: "cinema-ultra-cert/long-form-a",
    mp4Path: "cinema-ultra-cert/long-form-a/final/youtube-long-form-cinema-ultra-v2.mp4",
    fallbackTitle: "Las civilizaciones que pudieron existir antes de la humanidad (CINEMA ULTRA v2)",
    fallbackDurationSec: 1346,
  },
  "extraterrestres-01": {
    requestId: "c1a0000b-0000-4000-8000-000000002026",
    prefix: "cinema-ultra-cert/extraterrestres-01",
    mp4Path: "cinema-ultra-cert/extraterrestres-01/final/extraterrestres-cinema-ultra-v2.mp4",
    fallbackTitle: "¿Y si los extraterrestres diseñaron a la humanidad?",
    fallbackDurationSec: 1500,
  },
};

function reqEnv(name: string): string {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`Missing env: ${name}`);
  return v;
}

const note = (title: string, obj: unknown) => {
  console.log(`::notice title=${title}::${JSON.stringify(obj).replace(/[\r\n]+/g, " ").slice(0, 1800)}`);
};

type ScriptChapter = { index: number; title: string; narration: string };
type ScriptFile = { topic?: string; chapters?: ScriptChapter[] };
type AuditReport = {
  bytes?: number;
  durationSeconds?: number;
  youtubePackage?: unknown;
};

async function main() {
  const targetKey = process.env.CU_DELIVERY_TARGET?.trim() || "long-form-a";
  const cfg = TARGETS[targetKey];
  if (!cfg) throw new Error(`Unknown CU_DELIVERY_TARGET: ${targetKey}`);

  const supabase = createClient(reqEnv("NEXT_PUBLIC_SUPABASE_URL"), reqEnv("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // 1. Verificar identidad inequívoca del propietario (sin imprimir email)
  const { data: ownerRef, error: ownerErr } = await supabase
    .from("video_requests")
    .select("id, user_id")
    .eq("id", KNOWN_OWNER_REQUEST_ID)
    .maybeSingle();
  if (ownerErr) throw new Error(`owner lookup failed: ${ownerErr.message}`);
  if (!ownerRef?.user_id) throw new Error("OWNER_IDENTITY_UNVERIFIED");
  const ownerUserId = String(ownerRef.user_id);

  // 2. Verificar ausencia de conflicto de titularidad
  const { data: existing, error: exErr } = await supabase
    .from("video_requests")
    .select("id, user_id")
    .eq("id", cfg.requestId)
    .maybeSingle();
  if (exErr) throw new Error(`existing check failed: ${exErr.message}`);
  if (existing && String(existing.user_id) !== ownerUserId) {
    throw new Error("ROW_OWNERSHIP_CONFLICT");
  }

  // 3. Cargar metadatos existentes (preferir v2 si el MP4 es v2, sin regenerar nada)
  const isV2 = cfg.mp4Path.includes("-v2.mp4");
  const { data: repV2Blob } = isV2
    ? await supabase.storage.from(BUCKET).download(`${cfg.prefix}/audit-report-v2.json`)
    : { data: null };
  const { data: repV1Blob } = !repV2Blob
    ? await supabase.storage.from(BUCKET).download(`${cfg.prefix}/audit-report.json`)
    : { data: null };
  const repBlob = repV2Blob ?? repV1Blob;
  const rep = repBlob ? (JSON.parse(await repBlob.text()) as AuditReport) : null;

  const { data: scriptV2Blob } = isV2
    ? await supabase.storage.from(BUCKET).download(`${cfg.prefix}/script-v2.json`)
    : { data: null };
  const { data: scriptV1Blob } = !scriptV2Blob
    ? await supabase.storage.from(BUCKET).download(`${cfg.prefix}/script.json`)
    : { data: null };
  const scriptBlob = scriptV2Blob ?? scriptV1Blob;
  const script = scriptBlob ? (JSON.parse(await scriptBlob.text()) as ScriptFile) : null;

  const durationSec = Math.round(rep?.durationSeconds || cfg.fallbackDurationSec);
  const title = script?.topic || cfg.fallbackTitle;

  // 4. Copiar auxiliares a las rutas canónicas del request (conservando originales intactos)
  const srtDst = canonicalSubtitlePath(cfg.requestId, "es");
  const ytDst = youtubeMetadataPath(cfg.requestId);
  const stateDst = outputStateObjectPath(cfg.requestId);

  const { data: srtV2Blob } = isV2
    ? await supabase.storage.from(BUCKET).download(`${cfg.prefix}/subtitles-v2.srt`)
    : { data: null };
  const { data: srtV1Blob, error: srtErr } = !srtV2Blob
    ? await supabase.storage.from(BUCKET).download(`${cfg.prefix}/subtitles.srt`)
    : { data: null, error: null };
  const srtBlob = srtV2Blob ?? srtV1Blob;
  if (!srtBlob) throw new Error(`SRT download failed: ${srtErr?.message ?? "empty"}`);
  const { error: srtUpErr } = await supabase.storage.from(BUCKET).upload(srtDst, await srtBlob.arrayBuffer(), {
    contentType: "text/plain; charset=utf-8",
    upsert: true,
  });
  if (srtUpErr) throw new Error(`SRT copy failed: ${srtUpErr.message}`);

  if (rep?.youtubePackage) {
    const { error: ytUpErr } = await supabase.storage.from(BUCKET).upload(
      ytDst,
      Buffer.from(JSON.stringify(rep.youtubePackage, null, 2)),
      { contentType: "application/json; charset=utf-8", upsert: true },
    );
    if (ytUpErr) throw new Error(`YT package copy failed: ${ytUpErr.message}`);
  }

  const outState = {
    status: "UPLOADED",
    nativeBlackQc: "passed-v1",
    delivered: {
      bytes: rep?.bytes ?? null,
      durationSeconds: rep?.durationSeconds ?? durationSec,
      width: 1920,
      height: 1080,
      fps: 30,
      videoCodec: "h264",
      audioCodec: "aac",
    },
    profile: "cinema-ultra",
  };
  const { error: stUpErr } = await supabase.storage.from(BUCKET).upload(
    stateDst,
    Buffer.from(JSON.stringify(outState, null, 2)),
    { contentType: "application/json; charset=utf-8", upsert: true },
  );
  if (stUpErr) throw new Error(`state upload failed: ${stUpErr.message}`);

  // 5. Upsert idempotente de la fila única (ZERO cobros, ZERO workers disparados)
  const payload = {
    id: cfg.requestId,
    user_id: ownerUserId,
    mode: "long_form",
    status: "completed",
    production_quality_profile: "cinema_ultra",
    topic: title,
    style: "cinematic",
    duration_seconds: Math.min(1800, Math.max(180, durationSec)),
    language: "es",
    aspect_ratio: "16:9",
    video_path: cfg.mp4Path,
    provider_spend_cap_usd: null,
    reel_voice_id: "nPczCjzI2devNBz1zQrb",
    script_json: {
      topic: title,
      beats: (script?.chapters ?? []).map((c) => ({
        id: `ch-${String(c.index).padStart(2, "0")}`,
        type: "chapter",
        emotionalTone: "cinematic",
        narration: c.narration,
        claims: [],
        sources: [],
      })),
    },
  };
  const { error: upErr } = await supabase.from("video_requests").upsert(payload, { onConflict: "id" });
  if (upErr) throw new Error(`video_requests upsert failed: ${upErr.message}`);

  // 6. Verificación de acceso privado (sin imprimir URLs firmadas)
  const checkObj = async (obj: string) => {
    const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(obj, 60);
    if (error || !data?.signedUrl) return { ok: false, status: 0 };
    const r = await fetch(data.signedUrl, { method: "GET", headers: { Range: "bytes=0-1023" } });
    return { ok: r.ok || r.status === 206, status: r.status };
  };

  const access = {
    mp4: await checkObj(cfg.mp4Path),
    srt: await checkObj(srtDst),
    yt: rep?.youtubePackage ? await checkObj(ytDst) : { ok: false, status: 0 },
    state: await checkObj(stateDst),
  };

  note("owner_delivery_ok", {
    target: targetKey,
    requestId: cfg.requestId,
    durationSeconds: durationSec,
    appUrl: `https://atomicvid.app/dashboard/videos/${cfg.requestId}`,
    access,
  });
}

main().catch((err) => {
  console.log(`::error title=owner_delivery_err::${String(err).replace(/[\r\n]+/g, " ").slice(0, 1000)}`);
  console.error("[owner-delivery] FAILED:", err);
  process.exit(1);
});
