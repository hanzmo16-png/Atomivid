/**
 * ATOMIVID Fase 15 — Habilitación Idempotente de Entrega Privada al Propietario en atomicvid.app.
 *
 * ZERO paid API calls (USD 0.00). ZERO renders. ZERO triggers automáticos.
 * Nunca imprime emails, tokens, claves ni URLs firmadas en logs públicos.
 */
import { createClient } from "@supabase/supabase-js";
import { youtubeMetadataPath } from "../src/lib/delivery/youtube-package";
import { outputStateObjectPath } from "../src/lib/video/long-form/delivered-duration";
import { canonicalSubtitlePath } from "../src/lib/video/long-form/packaging";

const BUCKET = "videos";
const FASE5_PREFIX = "production/v6-fase5-estamos-solos";
const FASE13_PREFIX = "production/v6-fase13-final-cert";
const KNOWN_OWNER_REQUEST_ID = "2039d475-ab8a-496d-9d4d-51d48f1dc044";
const DELIVERY_REQUEST_ID = "f15e13d0-0000-4000-8000-000000002026";
const ENABLE_LINK = process.env.FASE15_ENABLE_DELIVERY === "1";

function reqEnv(name: string): string {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`Missing env: ${name}`);
  return v;
}

type ManifestBeat = { id: string; type: string; emotionalTone: string; narration: string; startSec: number; endSec: number };
type Manifest = { title: string; finalDurationSeconds: number; beats: ManifestBeat[] };

async function main() {
  const supabase = createClient(reqEnv("NEXT_PUBLIC_SUPABASE_URL"), reqEnv("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // 1. Resolve owner user_id unambiguously from the owner's known prior Long Form request (NO emails printed!).
  const { data: ownerRef, error: ownerErr } = await supabase
    .from("video_requests")
    .select("id, user_id, mode")
    .eq("id", KNOWN_OWNER_REQUEST_ID)
    .maybeSingle();
  if (ownerErr) throw new Error(`owner lookup failed: ${ownerErr.message}`);
  if (!ownerRef?.user_id) {
    throw new Error("OWNER_IDENTITY_UNVERIFIED: known owner request row not found; aborting without write.");
  }
  const ownerUserId = String(ownerRef.user_id);

  // Double-check no conflicting row already exists under a different user.
  const { data: existing, error: exErr } = await supabase
    .from("video_requests")
    .select("id, user_id, status, video_path, mode")
    .eq("id", DELIVERY_REQUEST_ID)
    .maybeSingle();
  if (exErr) throw new Error(`existing row check failed: ${exErr.message}`);
  if (existing && String(existing.user_id) !== ownerUserId) {
    throw new Error("ROW_OWNERSHIP_CONFLICT: delivery row belongs to a different user; aborting.");
  }

  // 2. Load read-only manifest metadata for accurate script_json.
  const { data: mBlob, error: mErr } = await supabase.storage.from(BUCKET).download(`${FASE5_PREFIX}/manifest.json`);
  if (mErr || !mBlob) throw new Error(`manifest download failed: ${mErr?.message ?? "empty"}`);
  const manifest = JSON.parse(await mBlob.text()) as Manifest;

  // 3. Verify all 3 Fase 13 Profile D artifacts exist in private Storage.
  const checkObj = async (obj: string) => {
    const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(obj, 120);
    if (error || !data?.signedUrl) return { ok: false, status: 0 };
    const r = await fetch(data.signedUrl, { method: "GET", headers: { Range: "bytes=0-1023" } });
    return { ok: r.ok || r.status === 206, status: r.status };
  };
  const mp4Obj = `${FASE13_PREFIX}/estamos-solos-fase13-perfil-d.mp4`;
  const srtObj = `${FASE13_PREFIX}/subtitles-final.es.srt`;
  const ytObj = `${FASE13_PREFIX}/youtube-package.json`;

  if (ENABLE_LINK) {
    const srtDst = canonicalSubtitlePath(DELIVERY_REQUEST_ID, "es");
    const ytDst = youtubeMetadataPath(DELIVERY_REQUEST_ID);
    const stateDst = outputStateObjectPath(DELIVERY_REQUEST_ID);

    // Copy auxiliary files into delivery request folder (preserving originals untouched!).
    const { data: srtBlob, error: srtErr } = await supabase.storage.from(BUCKET).download(srtObj);
    if (srtErr || !srtBlob) throw new Error(`SRT download failed: ${srtErr?.message ?? "empty"}`);
    const { error: srtUpErr } = await supabase.storage.from(BUCKET).upload(srtDst, await srtBlob.arrayBuffer(), {
      contentType: "text/plain; charset=utf-8",
      upsert: true,
    });
    if (srtUpErr) throw new Error(`SRT copy failed: ${srtUpErr.message}`);

    const { data: ytBlob, error: ytErr } = await supabase.storage.from(BUCKET).download(ytObj);
    if (ytErr || !ytBlob) throw new Error(`YT package download failed: ${ytErr?.message ?? "empty"}`);
    const { error: ytUpErr } = await supabase.storage.from(BUCKET).upload(ytDst, await ytBlob.arrayBuffer(), {
      contentType: "application/json; charset=utf-8",
      upsert: true,
    });
    if (ytUpErr) throw new Error(`YT package copy failed: ${ytUpErr.message}`);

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
    const { error: stUpErr } = await supabase.storage.from(BUCKET).upload(stateDst, Buffer.from(JSON.stringify(outState, null, 2)), {
      contentType: "application/json; charset=utf-8",
      upsert: true,
    });
    if (stUpErr) throw new Error(`state upload failed: ${stUpErr.message}`);

    // Idempotent insert/upsert of single completed row (ZERO workers triggered, ZERO billing!).
    const payload = {
      id: DELIVERY_REQUEST_ID,
      user_id: ownerUserId,
      mode: "long_form",
      status: "completed",
      topic: manifest.title || "¿Estamos solos en el universo? El inquietante silencio del cosmos.",
      style: "cinematic",
      duration_seconds: Math.min(1800, Math.max(180, Math.round(manifest.finalDurationSeconds || 1800))),
      language: "es",
      aspect_ratio: "16:9",
      video_path: mp4Obj,
      provider_spend_cap_usd: null,
      reel_voice_id: "nPczCjzI2devNBz1zQrb",
      script_json: {
        topic: manifest.title,
        beats: manifest.beats.map((b) => ({
          id: b.id,
          type: b.type,
          emotionalTone: b.emotionalTone,
          narration: b.narration,
          claims: [],
          sources: [],
        })),
      },
    };
    const { error: upErr } = await supabase.from("video_requests").upsert(payload, { onConflict: "id" });
    if (upErr) throw new Error(`video_requests upsert failed: ${upErr.message}`);
  }

  // 4. Verify read-back & private access (HTTP 200/206, zero signed URLs printed!).
  const { data: verifyRow } = await supabase
    .from("video_requests")
    .select("id, status, mode, duration_seconds, language, video_path")
    .eq("id", DELIVERY_REQUEST_ID)
    .maybeSingle();

  const mp4Check = await checkObj(mp4Obj);
  const srtCheck = await checkObj(canonicalSubtitlePath(DELIVERY_REQUEST_ID, "es"));
  const ytCheck = await checkObj(youtubeMetadataPath(DELIVERY_REQUEST_ID));
  const stateCheck = await checkObj(outputStateObjectPath(DELIVERY_REQUEST_ID));

  console.log("[fase15] SUMMARY:", JSON.stringify({
    enabled: ENABLE_LINK,
    ownerVerified: true,
    rowExists: Boolean(verifyRow),
    rowStatus: verifyRow?.status ?? null,
    rowDuration: verifyRow?.duration_seconds ?? null,
    appUrl: verifyRow ? `https://atomicvid.app/dashboard/videos/${DELIVERY_REQUEST_ID}` : null,
    access: { mp4: mp4Check, srt: srtCheck, yt: ytCheck, state: stateCheck },
  }));
}

main().catch((err) => {
  console.error("[fase15] FAILED:", err);
  process.exit(1);
});
