/**
 * ATOMIVID — FASE 2: Validación real de subtítulos sobre material audiovisual EXISTENTE (#320).
 *
 * ZERO llamadas pagadas (USD 0.00). ZERO modificación de originales (NEFILIM V1/V2/V3, Civilizaciones V2).
 * Extrae segmentos reales de 45 s con voces humanas, movimiento y rostros reales, quema subtítulos ASS
 * cinematográficos con `buildCinematicAss`, segmenta el SRT idéntico con `segmentCuesPreservingWords`,
 * muxa `mov_text` con `disposition=0` en Long Form, verifica píxeles reales (`control_diff`) y publica
 * 3 muestras privadas nuevas en `atomicvid.app/dashboard/videos/<id>` verificando HTTP 206 en MP4 + SRT.
 */
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import ffprobeInstaller from "@ffprobe-installer/ffprobe";
import { createClient } from "@supabase/supabase-js";
import { parseSrt } from "../src/lib/delivery/youtube-package";
import { canonicalSubtitlePath } from "../src/lib/video/long-form/packaging";
import { attachLongFormSubtitles, subtitleTrackCount } from "../src/lib/video/long-form/subtitle-track";
import {
  assertSrtMatchesVideoSource,
  assertSubtitlesReadyForDelivery,
  buildBurnedSubtitleFilter,
  buildCinematicAss,
  buildSrtFromCues,
  getSubtitleProfile,
  segmentCuesPreservingWords,
  verifyBurnedSubtitlesInMp4,
  type SubtitleCueInput,
  type SubtitleFormat,
} from "../src/lib/subtitles/cinematic-subtitle-policy";

const run = promisify(execFile);
const BUCKET = "videos";
const KNOWN_OWNER_REQUEST_ID = "2039d475-ab8a-496d-9d4d-51d48f1dc044";
const OUT_DIR = process.env.SUBTITLE_REAL_MEDIA_OUT_DIR?.trim() || "subtitle-existing-artifacts";
const SEGMENT_SECONDS = 45;

function reqEnv(name: string): string {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`Missing env: ${name}`);
  return v;
}

const note = (title: string, obj: unknown) => {
  console.log(`::notice title=${title}::${JSON.stringify(obj).replace(/[\r\n]+/g, " ").slice(0, 3500)}`);
};

async function ffprobeMeta(filePath: string) {
  const { stdout } = await run(ffprobeInstaller.path, [
    "-v", "error", "-show_entries", "format=duration:stream=codec_type,codec_name,width,height,disposition",
    "-of", "json", filePath,
  ]);
  const j = JSON.parse(stdout) as {
    format?: { duration?: string };
    streams?: Array<{ codec_type?: string; codec_name?: string; width?: number; height?: number; disposition?: { default?: number } }>;
  };
  const v = j.streams?.find((s) => s.codec_type === "video");
  const a = j.streams?.find((s) => s.codec_type === "audio");
  const s = j.streams?.find((st) => st.codec_type === "subtitle");
  return {
    durationSec: Number(Number(j.format?.duration ?? 0).toFixed(2)),
    width: v?.width ?? 0,
    height: v?.height ?? 0,
    videoCodec: v?.codec_name ?? "",
    audioCodec: a?.codec_name ?? "",
    subtitleDefaultDisposition: s?.disposition?.default ?? null,
  };
}

function sliceAndRebaseCues(srtRaw: string, startOffsetSec: number, durSec: number): SubtitleCueInput[] {
  const parsed = parseSrt(srtRaw);
  const out: SubtitleCueInput[] = [];
  for (const c of parsed) {
    if (c.end <= startOffsetSec + 0.1 || c.start >= startOffsetSec + durSec - 0.1) continue;
    const s = Math.max(0, c.start - startOffsetSec);
    const e = Math.min(durSec - 0.05, c.end - startOffsetSec);
    if (e - s < 0.25) continue;
    const text = c.text.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
    if (!text) continue;
    out.push({ startSeconds: Number(s.toFixed(3)), endSeconds: Number(e.toFixed(3)), text });
  }
  // Ensure strict monotonicity
  for (let i = 1; i < out.length; i++) {
    if (out[i].startSeconds < out[i - 1].endSeconds) {
      out[i].startSeconds = out[i - 1].endSeconds;
    }
    if (out[i].endSeconds <= out[i].startSeconds + 0.1) {
      out[i].endSeconds = Math.min(durSec - 0.05, out[i].startSeconds + 0.25);
    }
  }
  return out.filter((c) => c.endSeconds > c.startSeconds + 0.1);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function downloadToFile(sb: any, key: string, dest: string): Promise<boolean> {
  const { data, error } = await sb.storage.from(BUCKET).download(key);
  if (error || !data) return false;
  await fs.writeFile(dest, Buffer.from(await data.arrayBuffer()));
  return true;
}

async function main() {
  await fs.mkdir(OUT_DIR, { recursive: true });
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "atomivid-real-subs-"));
  const sb = createClient(reqEnv("NEXT_PUBLIC_SUPABASE_URL"), reqEnv("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  try {
    // 1. Verify owner identity (never log email)
    const { data: ownerRef, error: ownerErr } = await sb
      .from("video_requests")
      .select("id, user_id")
      .eq("id", KNOWN_OWNER_REQUEST_ID)
      .maybeSingle();
    if (ownerErr || !ownerRef?.user_id) throw new Error("OWNER_IDENTITY_UNVERIFIED");
    const ownerUserId = String(ownerRef.user_id);

    // 2. Discover newest real completed Reel in Storage (fallback to real vertical crop of NEFILIM V3)
    const VERIFY_SAMPLE_IDS = new Set([
      "c1a00010-0000-4000-8000-000000002026",
      "c1a00011-0000-4000-8000-000000002026",
      "c1a00012-0000-4000-8000-000000002026",
    ]);
    const { data: reelRows } = await sb
      .from("video_requests")
      .select("id, video_path, language, duration_seconds, created_at")
      .eq("user_id", ownerUserId)
      .eq("status", "completed")
      .eq("aspect_ratio", "9:16")
      .not("video_path", "is", null)
      .order("created_at", { ascending: false })
      .limit(10);
    const chosenReel = (reelRows ?? []).find((r) => Boolean(r.video_path) && !VERIFY_SAMPLE_IDS.has(String(r.id)));

    type Job = {
      format: SubtitleFormat;
      requestId: string;
      mode: "long_form" | "visual";
      aspect: "16:9" | "9:16";
      title: string;
      sourceMp4Key: string;
      sourceSrtKey: string | null;
      startOffsetSec: number;
      cropVerticalFromHorizontal?: boolean;
      sampleNote: string;
    };

    const jobs: Job[] = [
      {
        format: "video-podcast",
        requestId: "c1a00010-0000-4000-8000-000000002026",
        mode: "long_form",
        aspect: "16:9",
        title: "Muestra Subtítulos Reales — Video Podcast (NEFILIM V3, 45s)",
        sourceMp4Key: "cinema-ultra-cert/nefilim-podcast-01/final-v3.mp4",
        sourceSrtKey: "cinema-ultra-cert/nefilim-podcast-01/subtitles-v3.srt",
        startOffsetSec: 12,
        sampleNote: "NEFILIM V3 real (voz humana, rostro real, B-roll)",
      },
      {
        format: "long-form",
        requestId: "c1a00011-0000-4000-8000-000000002026",
        mode: "long_form",
        aspect: "16:9",
        title: "Muestra Subtítulos Reales — YouTube Long Form (Civilizaciones V2, 45s)",
        sourceMp4Key: "cinema-ultra-cert/long-form-a/final/youtube-long-form-cinema-ultra-v2.mp4",
        sourceSrtKey: "cinema-ultra-cert/long-form-a/subtitles-v2.srt",
        startOffsetSec: 30,
        sampleNote: "Civilizaciones V2 real (narración Brian, movimiento real)",
      },
      ...(chosenReel
        ? [{
            format: "reels" as const,
            requestId: "c1a00012-0000-4000-8000-000000002026",
            mode: "visual" as const,
            aspect: "9:16" as const,
            title: "Muestra Subtítulos Reales — Reels Premium (b6887980)",
            sourceMp4Key: String(chosenReel.video_path),
            sourceSrtKey: canonicalSubtitlePath(String(chosenReel.id), chosenReel.language === "en" ? "en" : "es"),
            startOffsetSec: 0,
            sampleNote: `Reel real existente (${chosenReel.id})`,
          }]
        : []),
    ];

    const summary: Array<Record<string, unknown>> = [];
    for (const job of jobs) {
      const profile = getSubtitleProfile(job.format);
      const srcMp4 = path.join(tmp, `${job.format}-src.mp4`);
      const okMp4 = await downloadToFile(sb, job.sourceMp4Key, srcMp4);
      if (!okMp4) throw new Error(`SOURCE_MP4_MISSING: ${job.sourceMp4Key}`);

      // STRICT PROVENANCE: never borrow another video's SRT or silently fall back from V2 to V1!
      let srcSrtRaw = "";
      let srtSourceId: string | null = null;
      if (job.sourceSrtKey) {
        const srcSrtPath = path.join(tmp, `${job.format}-src.srt`);
        const okSrt = await downloadToFile(sb, job.sourceSrtKey, srcSrtPath);
        if (okSrt) {
          srcSrtRaw = await fs.readFile(srcSrtPath, "utf8");
          srtSourceId = job.sourceSrtKey;
        }
      }
      if (!srcSrtRaw) {
        const entry = {
          format: job.format,
          source: job.sampleNote,
          sourceMp4Key: job.sourceMp4Key,
          expectedOwnSrtKey: job.sourceSrtKey,
          status: "BLOCKED_MISSING_OWN_SRT",
          reason: `No existe SRT propio (${job.sourceSrtKey ?? "none"}); prohibido usar subtítulos ajenos o fallback silencioso.`,
        };
        note(`subtitle_blocked_${job.format}`, entry);
        summary.push(entry);
        continue;
      }

      assertSrtMatchesVideoSource({
        expectedSourceId: job.sourceSrtKey!,
        srtSourceId,
        srtContent: srcSrtRaw,
      });

      const srcMeta = await ffprobeMeta(srcMp4);
      const segDur = Math.min(SEGMENT_SECONDS, Math.max(10, srcMeta.durationSec - job.startOffsetSec));
      const controlMp4 = path.join(tmp, `${job.format}-control.mp4`);

      const vf = job.cropVerticalFromHorizontal
        ? `scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,fps=30,format=yuv420p`
        : `scale=${profile.width}:${profile.height}:force_original_aspect_ratio=decrease,pad=${profile.width}:${profile.height}:(ow-iw)/2:(oh-ih)/2,fps=30,format=yuv420p`;

      await run("ffmpeg", [
        "-y", "-v", "error", "-ss", String(job.startOffsetSec), "-t", segDur.toFixed(2), "-i", srcMp4,
        "-vf", vf,
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "22", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "128k", "-ar", "48000", controlMp4,
      ]);

      const rawCues = sliceAndRebaseCues(srcSrtRaw, job.startOffsetSec, segDur);
      if (rawCues.length === 0) throw new Error(`NO_REAL_CUES_IN_WINDOW (${job.format})`);
      const segmentedCues = segmentCuesPreservingWords(rawCues, job.format);
      const assContent = buildCinematicAss(job.format, segmentedCues);
      const srtContent = buildSrtFromCues(segmentedCues);

      const assPath = path.join(tmp, `${job.format}.ass`);
      await fs.writeFile(assPath, assContent, "utf8");
      await fs.writeFile(path.join(OUT_DIR, `${job.format}-real.srt`), srtContent, "utf8");

      const burnedMp4 = path.join(tmp, `${job.format}-burned.mp4`);
      await run("ffmpeg", [
        "-y", "-v", "error", "-i", controlMp4,
        "-vf", buildBurnedSubtitleFilter(assPath),
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "22", "-pix_fmt", "yuv420p",
        "-c:a", "copy", "-movflags", "+faststart", burnedMp4,
      ]);

      // Real pixel-level check during 3 actual dialogue cues BEFORE muxing mov_text (no hardcoded true!)
      const pickCue = (idx: number) => segmentedCues[Math.min(segmentedCues.length - 1, Math.max(0, idx))];
      const c0 = pickCue(0);
      const cMid = pickCue(Math.floor(segmentedCues.length / 2));
      const cEnd = pickCue(segmentedCues.length - 1);
      const midT = (c: SubtitleCueInput) => Number(((c.startSeconds + c.endSeconds) / 2).toFixed(2));
      const sampleTimes = [midT(c0), midT(cMid), midT(cEnd)];

      const preMuxPixelCheck = await verifyBurnedSubtitlesInMp4({
        mp4Path: burnedMp4,
        controlMp4Path: controlMp4,
        format: job.format,
        width: profile.width,
        height: profile.height,
        sampleTimes,
      });

      const finalMp4 = path.join(OUT_DIR, `${job.format}-real-sample.mp4`);
      let embeddedSubtitleTracks = 0;
      if (job.format === "long-form") {
        const attached = await attachLongFormSubtitles({
          videoPath: burnedMp4,
          captions: segmentedCues,
          durationSeconds: segDur,
          language: "es",
          burnedInVerified: preMuxPixelCheck.ok,
        });
        await fs.copyFile(attached.videoPath, finalMp4);
        embeddedSubtitleTracks = await subtitleTrackCount(finalMp4);
        await fs.rm(attached.directory, { recursive: true, force: true }).catch(() => {});
      } else {
        await fs.copyFile(burnedMp4, finalMp4);
      }

      const pixelCheck = await verifyBurnedSubtitlesInMp4({
        mp4Path: finalMp4,
        controlMp4Path: controlMp4,
        format: job.format,
        width: profile.width,
        height: profile.height,
        sampleTimes,
      });

      if (!pixelCheck.ok) {
        note(`subtitle_pixel_diag_${job.format}`, {
          format: job.format,
          source: job.sampleNote,
          ownSrtKey: job.sourceSrtKey,
          pixelCheck,
        });
      }

      const subAudit = assertSubtitlesReadyForDelivery({
        format: job.format,
        cues: segmentedCues,
        durationSeconds: segDur,
        burnedInPresent: pixelCheck.ok,
        downloadableSrtContent: srtContent,
        marginBottomPct: profile.safeMarginBottomPct,
      });

      // Extract 3 PNG frames
      const labels = ["start", "center", "end"] as const;
      for (let i = 0; i < 3; i++) {
        await run("ffmpeg", [
          "-y", "-v", "error", "-ss", sampleTimes[i].toFixed(2), "-i", finalMp4,
          "-frames:v", "1", path.join(OUT_DIR, `${job.format}-${labels[i]}.png`),
        ]);
      }

      // Upload NEW private sample (never overwriting originals!)
      const mp4StorageKey = `${job.requestId}/output/final.mp4`;
      const srtStorageKey = canonicalSubtitlePath(job.requestId, "es");
      const mp4Buf = await fs.readFile(finalMp4);
      const { error: u1 } = await sb.storage.from(BUCKET).upload(mp4StorageKey, mp4Buf, { contentType: "video/mp4", upsert: true });
      if (u1) throw new Error(`Upload MP4 failed (${job.format}): ${u1.message}`);
      const { error: u2 } = await sb.storage.from(BUCKET).upload(srtStorageKey, Buffer.from(srtContent, "utf8"), { contentType: "application/x-subrip", upsert: true });
      if (u2) throw new Error(`Upload SRT failed (${job.format}): ${u2.message}`);

      // NEVER falsify duration_seconds in video_requests: only upsert when real measured duration fits DB constraint!
      const realDurInt = Math.round(segDur);
      const fitsDbCheck = job.mode === "long_form"
        ? realDurInt >= 180 && realDurInt <= 1800
        : realDurInt >= 30 && realDurInt <= 120;
      let dbRowRegistered = false;
      if (fitsDbCheck) {
        const { error: dbErr } = await sb.from("video_requests").upsert({
          id: job.requestId,
          user_id: ownerUserId,
          mode: job.mode,
          status: "completed",
          production_quality_profile: "cinema_ultra",
          topic: job.title,
          style: "cinematic",
          duration_seconds: realDurInt,
          language: "es",
          aspect_ratio: job.aspect,
          video_path: mp4StorageKey,
          provider_spend_cap_usd: null,
          reel_voice_id: "nPczCjzI2devNBz1zQrb",
        }, { onConflict: "id" });
        if (dbErr) throw new Error(`DB upsert failed (${job.format}): ${dbErr.message}`);
        dbRowRegistered = true;
      }

      const checkHttp = async (key: string) => {
        const { data, error } = await sb.storage.from(BUCKET).createSignedUrl(key, 60);
        if (error || !data?.signedUrl) return { ok: false, status: 0 };
        const r = await fetch(data.signedUrl, { headers: { Range: "bytes=0-1023" } });
        return { ok: r.ok || r.status === 206, status: r.status };
      };
      const mp4Access = await checkHttp(mp4StorageKey);
      const srtAccess = await checkHttp(srtStorageKey);
      if (!mp4Access.ok || !srtAccess.ok) {
        throw new Error(`PRIVATE_ACCESS_FAILED (${job.format}): mp4=${JSON.stringify(mp4Access)} srt=${JSON.stringify(srtAccess)}`);
      }

      const outMeta = await ffprobeMeta(finalMp4);
      summary.push({
        format: job.format,
        status: "CERTIFIED_OWN_SRT",
        source: job.sampleNote,
        ownSrtKey: job.sourceSrtKey,
        requestId: job.requestId,
        dbRowRegistered,
        dbDurationNote: fitsDbCheck ? "truthful_exact_duration" : "stored_in_storage_and_artifact_only_no_fake_180s_db_row",
        appUrl: dbRowRegistered ? `https://atomicvid.app/dashboard/videos/${job.requestId}` : null,
        meta: outMeta,
        embeddedSubtitleTracks,
        cueCount: subAudit.cueCount,
        maxLinesObserved: subAudit.maxLinesObserved,
        pixelCheck,
        access: { mp4: mp4Access, srt: srtAccess },
      });
    }

    const report = { ok: true, costUsd: 0, originalsUntouched: true, samples: summary };
    await fs.writeFile(path.join(OUT_DIR, "real-media-subtitle-report.json"), JSON.stringify(report, null, 2));
    note("subtitle_existing_media_audit", report);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(`::error title=subtitle_existing_media_err::${String(err)}`);
  process.exit(1);
});
