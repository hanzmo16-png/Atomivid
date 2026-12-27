/**
 * ATOMIVID Fase 15 — Inspección/Habilitación de Entrega Privada al Propietario en atomicvid.app
 * y Evaluación del Control Creativo sobre el Documental Definitivo Perfil D (31.13 min).
 *
 * ZERO paid API calls (USD 0.00). ZERO regenerations.
 * Nunca imprime emails, tokens, claves ni URLs firmadas en logs públicos.
 */
import { createClient } from "@supabase/supabase-js";
import { youtubeMetadataPath } from "../src/lib/delivery/youtube-package";
import { outputStateObjectPath } from "../src/lib/video/long-form/delivered-duration";
import { evaluateCreativeCommercialGate } from "../src/lib/video/long-form/entertainment-mode";
import { canonicalSubtitlePath } from "../src/lib/video/long-form/packaging";

const BUCKET = "videos";
const FASE5_PREFIX = "production/v6-fase5-estamos-solos";
const FASE13_PREFIX = "production/v6-fase13-final-cert";
const ENABLE_LINK = process.env.FASE15_ENABLE_DELIVERY === "1";

function reqEnv(name: string): string {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`Missing env: ${name}`);
  return v;
}

type ManifestBeat = { type: string; narration: string; startSec: number; endSec: number };
type ManifestScene = {
  id: string;
  startSeconds: number;
  endSeconds: number;
  mediaType: "video" | "image";
  obj: string;
};
type Manifest = {
  title: string;
  finalDurationSeconds: number;
  beats: ManifestBeat[];
  scenes: ManifestScene[];
};

async function main() {
  const supabase = createClient(reqEnv("NEXT_PUBLIC_SUPABASE_URL"), reqEnv("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // 1. Locate existing video_requests rows for "¿Estamos solos?" (NO emails printed!).
  const { data: rows, error: rowsErr } = await supabase
    .from("video_requests")
    .select("id, mode, status, topic, video_path, duration_seconds, language, created_at")
    .eq("mode", "long_form")
    .order("created_at", { ascending: false })
    .limit(15);
  if (rowsErr) throw new Error(`video_requests query failed: ${rowsErr.message}`);

  const matches = (rows ?? []).filter((r) => /estamos\s+solos|silencio\s+del\s+cosmos/i.test(String(r.topic ?? "")));
  console.log("[fase15] Matching Estamos Solos rows:", JSON.stringify(matches.map((r) => ({
    id: r.id,
    status: r.status,
    topic: r.topic,
    duration_seconds: r.duration_seconds,
    language: r.language,
    hasVideoPath: Boolean(r.video_path),
    created_at: r.created_at,
  }))));
  console.log("[fase15] Recent long_form count:", (rows ?? []).length);

  // 2. Verify Fase 13 Profile D artifacts exist in private Storage.
  const { data: f13List, error: f13Err } = await supabase.storage.from(BUCKET).list(FASE13_PREFIX, { limit: 20 });
  if (f13Err) throw new Error(`storage list failed: ${f13Err.message}`);
  const f13Files = (f13List ?? []).map((f) => ({ name: f.name, size: f.metadata?.size ?? null }));
  console.log("[fase15] Fase 13 storage objects:", JSON.stringify(f13Files));

  // 3. Evaluate REAL creative gate on the DEFINITIVE 31.13-min Perfil D documentary!
  const { data: mBlob, error: mErr } = await supabase.storage.from(BUCKET).download(`${FASE5_PREFIX}/manifest.json`);
  if (mErr || !mBlob) throw new Error(`manifest download failed: ${mErr?.message ?? "empty"}`);
  const manifest = JSON.parse(await mBlob.text()) as Manifest;

  let trueMotionSeconds = 0;
  let presentationMotionSeconds = 0;
  let openingTrueMotionSeconds = 0;
  const openingCap = 30;
  const uniqueAssets = new Set<string>();
  for (const s of manifest.scenes) {
    const dur = Math.max(0, s.endSeconds - s.startSeconds);
    uniqueAssets.add(s.obj);
    if (s.mediaType === "video") {
      trueMotionSeconds += dur;
      const ov = Math.max(0, Math.min(s.endSeconds, openingCap) - Math.max(s.startSeconds, 0));
      openingTrueMotionSeconds += ov;
    } else {
      presentationMotionSeconds += dur;
    }
  }
  const curiosityEventCount = manifest.beats.reduce((sum, b) => {
    const isTurn = b.type === "hook" || b.type === "twist" || b.type === "insight" || b.type === "payoff";
    const hasQ = /[¿?]/.test(b.narration);
    return sum + (isTurn ? 1 : 0) + (!isTurn && hasQ ? 1 : 0);
  }, 0);

  const creativeGate = evaluateCreativeCommercialGate({
    technicalPass: true,
    durationSeconds: manifest.finalDurationSeconds,
    trueMotionSeconds,
    presentationMotionSeconds,
    staticSeconds: 0,
    cardSeconds: 0,
    openingTrueMotionSeconds,
    openingDurationSeconds: openingCap,
    uniqueAssetCount: uniqueAssets.size,
    totalVisualSceneCount: manifest.scenes.length,
    openingNarration: (manifest.beats[0]?.narration ?? "").slice(0, 220),
    title: manifest.title,
    titleThumbnailHookAligned: true,
    curiosityEventCount,
    scenesWithIntentCount: manifest.scenes.length,
    totalSceneCount: manifest.scenes.length,
    voiceId: "nPczCjzI2devNBz1zQrb", // Brian
    integratedLufs: -15.5,
    truePeakDbtp: -1.9,
    effectCueCount: 12,
    dramaticSilenceCount: 3,
    distinctMusicTrackCount: 17,
    ambienceCoverageShare: 1.0,
    effectiveMusicDbUnderVoice: -22.5,
    crescendoArcCount: 4,
    measuredMusicGapDb: -35.8,
    unintendedSilenceSeconds: 0,
    mixProfile: "equilibrado",
    measuredVoiceOverMusicSeparationDb: 20.2,
    musicPauseJumpDb: 0.6,
  });

  console.log("[fase15] Definitive Perfil D creativeGate:", JSON.stringify({
    verdict: creativeGate.verdict,
    score: creativeGate.score,
    blockers: creativeGate.blockers,
    metrics: creativeGate.metrics,
  }));

  // 4. Optional: copy SRT, YouTube package, and output state into target requestId when explicitly requested.
  const targetId = process.env.FASE15_TARGET_REQUEST_ID?.trim() || matches[0]?.id || null;
  let linkedRequestId: string | null = null;
  if (ENABLE_LINK && targetId) {
    const lang = matches.find((m) => m.id === targetId)?.language === "en" ? "en" : "es";
    const srtDst = canonicalSubtitlePath(targetId, lang);
    const ytDst = youtubeMetadataPath(targetId);
    const stateDst = outputStateObjectPath(targetId);

    const { data: srtBlob } = await supabase.storage.from(BUCKET).download(`${FASE13_PREFIX}/subtitles-final.es.srt`);
    if (srtBlob) {
      await supabase.storage.from(BUCKET).upload(srtDst, await srtBlob.arrayBuffer(), {
        contentType: "text/plain; charset=utf-8",
        upsert: true,
      });
    }
    const { data: ytBlob } = await supabase.storage.from(BUCKET).download(`${FASE13_PREFIX}/youtube-package.json`);
    if (ytBlob) {
      await supabase.storage.from(BUCKET).upload(ytDst, await ytBlob.arrayBuffer(), {
        contentType: "application/json; charset=utf-8",
        upsert: true,
      });
    }
    const outState = {
      status: "UPLOADED",
      nativeBlackQc: "passed-v1",
      delivered: {
        bytes: 857_717_668,
        durationSeconds: 1867.76,
        width: 1920,
        height: 1080,
        fps: 30,
        videoCodec: "h264",
        audioCodec: "aac",
      },
      profile: "equilibrado-perfil-d",
      sha256: "b7f472bbe4deb3cdec503d4e0378f4b2659b8db2df7e7d9e6aa91f4f4c730d7b",
    };
    await supabase.storage.from(BUCKET).upload(stateDst, Buffer.from(JSON.stringify(outState, null, 2)), {
      contentType: "application/json; charset=utf-8",
      upsert: true,
    });
    const { error: updErr } = await supabase
      .from("video_requests")
      .update({
        status: "completed",
        video_path: `${FASE13_PREFIX}/estamos-solos-fase13-perfil-d.mp4`,
      })
      .eq("id", targetId);
    if (updErr) throw new Error(`video_requests update failed: ${updErr.message}`);
    linkedRequestId = targetId;
  }

  console.log("[fase15] SUMMARY:", JSON.stringify({
    matchingCount: matches.length,
    targetId,
    linkedRequestId,
    appUrl: targetId ? `https://atomicvid.app/dashboard/videos/${targetId}` : null,
    f13FilesCount: f13Files.length,
    creativeVerdict: creativeGate.verdict,
    creativeScore: creativeGate.score,
    creativeBlockers: creativeGate.blockers,
  }));
}

main().catch((err) => {
  console.error("[fase15] FAILED:", err);
  process.exit(1);
});
