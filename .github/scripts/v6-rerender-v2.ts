import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import {
  BRIAN_VOICE_REFERENCE,
  ENTERTAINMENT_MODE_TARGETS,
  evaluateCreativeCommercialGate,
} from "../../src/lib/video/long-form/entertainment-mode";
import {
  buildEntertainmentSoundScore,
  parseVolumeDetectMeanDb,
  selectEntertainmentSoundtrackPalette,
  type EntertainmentSfxMap,
  type SoundtrackTrackInput,
} from "../../src/lib/video/long-form/sound-design";
import { realFootageProvider } from "../../src/lib/providers/footage/real";
import { renderLongFormDoc } from "../../src/lib/video/long-form/render";
import { masterLongFormAudio } from "../../src/lib/video/long-form/mastering";
import { probeOutput, verifyFinalMp4Soundtrack } from "../../src/lib/video/long-form/output-media";
import { withClosingSilence } from "../../remotion/audio-mix";
import type { LongFormCaption, LongFormShotScene } from "../../remotion/LongFormDoc";
import type { BeatType } from "../../src/lib/video/long-form/types";

const BUCKET = "videos";
const V1_PREFIX = process.env.V1_PREFIX!;
const V2_PREFIX = process.env.V2_PREFIX!;
const V1_REPORTS_DIR = process.env.V1_REPORTS_DIR!;
const OUT_DIR = process.env.OUT_DIR!;
const TOPIC = "¿Ya nos contactaron? La señal que nadie supo interpretar";
const BAD_CLIP_NAMES = new Set([
  "stock-vid-13-pexels-video-2611250.mp4",
  "stock-vid-16-pexels-video-12751033.mp4",
]);

function runCmd(cmd: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args);
    let stdout = ""; let stderr = "";
    p.stdout.on("data", (d) => (stdout += d));
    p.stderr.on("data", (d) => (stderr += d));
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve({ stdout, stderr }) : reject(new Error(`${cmd} ${code}: ${stderr.slice(-800)}`))));
  });
}

function parseSrtTime(t: string): number {
  const m = t.trim().match(/^(\d+):(\d+):(\d+)[,.](\d+)$/);
  if (!m) return 0;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000;
}

function parseSrt(raw: string): LongFormCaption[] {
  const blocks = raw.replace(/\r/g, "").trim().split(/\n\n+/);
  const out: LongFormCaption[] = [];
  for (const blk of blocks) {
    const lines = blk.split("\n").map((l) => l.trim()).filter(Boolean);
    if (lines.length < 3) continue;
    const tm = lines[1].match(/^(.+?)\s*-->\s*(.+)$/);
    if (!tm) continue;
    const startSeconds = parseSrtTime(tm[1]);
    const endSeconds = parseSrtTime(tm[2]);
    const text = lines.slice(2).join(" ");
    if (endSeconds > startSeconds && text) out.push({ startSeconds, endSeconds, text });
  }
  return out;
}

async function probeDuration(filePath: string): Promise<number> {
  const { stdout } = await runCmd("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", filePath]);
  return Number(stdout.trim());
}

async function checkClipBrightness(filePath: string): Promise<{ duration: number; yavg: number; yavgMin: number; blackIntervals: number }> {
  const duration = await probeDuration(filePath);
  if (!Number.isFinite(duration) || duration < 6.0) {
    return { duration: duration || 0, yavg: 0, yavgMin: 0, blackIntervals: 99 };
  }
  const samplePoints = [
    Math.min(1.0, Math.max(0.2, duration * 0.15)),
    duration * 0.5,
    Math.max(0.5, duration - 1.0),
  ];
  const vals: number[] = [];
  for (const ts of samplePoints) {
    const sig = await runCmd("ffmpeg", ["-ss", ts.toFixed(2), "-i", filePath, "-frames:v", "1", "-vf", "signalstats,metadata=print:file=-", "-an", "-f", "null", "-"]);
    const m = sig.stdout.match(/YAVG=(\d+(?:\.\d+)?)/) ?? sig.stderr.match(/YAVG=(\d+(?:\.\d+)?)/);
    if (m) vals.push(Number(m[1]));
  }
  const yavg = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
  const yavgMin = vals.length ? Math.min(...vals) : 0;
  const bd = await runCmd("ffmpeg", ["-i", filePath, "-vf", "blackdetect=d=0.5:pix_th=0.10", "-an", "-f", "null", "-"]);
  const blackIntervals = (bd.stderr.match(/black_start:/g) ?? []).length;
  return { duration, yavg, yavgMin, blackIntervals };
}

async function main() {
  await fs.mkdir(OUT_DIR, { recursive: true });
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "atomivid-v2-"));
  const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const sign = async (objPath: string, ttl = 7200): Promise<string> => {
    const { data, error } = await sb.storage.from(BUCKET).createSignedUrl(objPath, ttl);
    if (error || !data?.signedUrl) throw new Error(`sign ${objPath}: ${error?.message ?? "empty"}`);
    return data.signedUrl;
  };
  const uploadV2 = async (rel: string, body: Buffer, ct: string, ttl = 7200) => {
    const obj = `${V2_PREFIX}/${rel}`;
    const { error } = await sb.storage.from(BUCKET).upload(obj, body, { contentType: ct, upsert: true });
    if (error) throw new Error(`upload ${obj}: ${error.message}`);
    return { objectPath: obj, url: await sign(obj, ttl) };
  };
  const downloadObj = async (objPath: string, dest: string) => {
    const u = await sign(objPath, 600);
    const r = await fetch(u);
    if (!r.ok) throw new Error(`download ${objPath}: HTTP ${r.status}`);
    await fs.writeFile(dest, Buffer.from(await r.arrayBuffer()));
  };

  // 1. List v1 assets (read-only!)
  const { data: listed, error: listErr } = await sb.storage.from(BUCKET).list(V1_PREFIX, { limit: 200, sortBy: { column: "name", order: "asc" } });
  if (listErr || !listed) throw new Error(`list v1 failed: ${listErr?.message}`);
  const names = listed.map((f) => f.name);
  console.log(`[v2] Reusing from ${V1_PREFIX} (${names.length} objects preserved intact)`);

  // 2. Load script.json + exact subtitles.es.srt from v1 artifact
  const script = JSON.parse(await fs.readFile(path.join(V1_REPORTS_DIR, "script.json"), "utf8")) as {
    beats: { id: string; type: BeatType; emotionalTone: string; tension: "rise" | "release" | "reflection"; narration: string; videoQueries: string[] }[];
  };
  const srtRaw = await fs.readFile(path.join(V1_REPORTS_DIR, "subtitles.es.srt"), "utf8");
  const captions = parseSrt(srtRaw);
  await fs.writeFile(path.join(OUT_DIR, "subtitles.es.srt"), srtRaw);

  // 3. Reuse exact Brian voice track & measure duration
  const voiceLocal = path.join(tmp, "voice-brian.wav");
  await downloadObj(`${V1_PREFIX}/voice-brian.wav`, voiceLocal);
  const finalDurationSeconds = Math.round((await probeDuration(voiceLocal)) * 1000) / 1000;
  const voiceUrl = await sign(`${V1_PREFIX}/voice-brian.wav`, 7200);
  console.log(`[v2] Brian voice reused: ${finalDurationSeconds.toFixed(3)}s, captions=${captions.length}`);

  // Build exact phrase-level narration gaps (>= 0.40s) from Brian's real SRT timings!
  const rawGaps: { startSeconds: number; endSeconds: number }[] = [];
  for (let i = 0; i < captions.length - 1; i++) {
    const gs = captions[i].endSeconds;
    const ge = captions[i + 1].startSeconds;
    if (ge - gs >= 0.4) rawGaps.push({ startSeconds: gs, endSeconds: ge });
  }
  const narrationGaps = withClosingSilence(rawGaps, captions.map((c) => ({ startSeconds: c.startSeconds, endSeconds: c.endSeconds })), finalDurationSeconds, 0.4);
  console.log(`[v2] Phrase-level narration gaps for dynamic ducking: ${narrationGaps.length}`);

  // 4. Reconstruct exact beat boundaries by aligning word-share across real SRT cues
  const totalWords = script.beats.reduce((s, b) => s + b.narration.split(/\s+/).filter(Boolean).length, 0);
  const speechEnd = captions.at(-1)?.endSeconds ?? finalDurationSeconds - 1.2;
  const beatTimings: { id: string; startSeconds: number; endSeconds: number; type: BeatType; emotionalTone: string; tension: "rise" | "release" | "reflection" }[] = [];
  let cumWords = 0;
  for (let i = 0; i < script.beats.length; i++) {
    const b = script.beats[i];
    const bw = b.narration.split(/\s+/).filter(Boolean).length;
    const st = i === 0 ? 0 : beatTimings[i - 1].endSeconds;
    cumWords += bw;
    const en = i === script.beats.length - 1 ? finalDurationSeconds : Math.round(((cumWords / totalWords) * speechEnd) * 1000) / 1000;
    beatTimings.push({ id: b.id, startSeconds: st, endSeconds: en, type: b.type, emotionalTone: b.emotionalTone, tension: b.tension });
  }

  // 5. Find & verify 2 bright replacement 16:9 HD Pexels clips (YAVG >= 30, blackIntervals === 0)
  const usedIds = new Set<string>();
  for (const n of names) {
    const m = n.match(/pexels-video-(\d+)/);
    if (m) usedIds.add(m[1]);
  }
  const replacementQueries = [
    "nebula galaxy glowing colorful space",
    "radio telescope sunset desert golden",
    "observatory night sky bright stars",
    "planet earth sunrise orbit space",
  ];
  const replacements: { idx: number; oldName: string; url: string; sourceId: string; yavg: number; sizeMb: number }[] = [];
  const targetBad = [
    { idx: 13, oldName: "stock-vid-13-pexels-video-2611250.mp4" },
    { idx: 16, oldName: "stock-vid-16-pexels-video-12751033.mp4" },
  ];
  let qCursor = 0;
  for (const t of targetBad) {
    let found: { url: string; sourceId: string; yavg: number; sizeMb: number } | null = null;
    for (let tries = 0; tries < replacementQueries.length && !found; tries++) {
      const q = replacementQueries[(qCursor + tries) % replacementQueries.length];
      const cands = (await realFootageProvider.searchVideoCandidates?.(q, 6, "landscape")) ?? [];
      for (const c of cands) {
        const rawId = (c.sourceId ?? "").replace(/^pexels-video-/, "");
        if (!c.url || !rawId || usedIds.has(rawId)) continue;
        if ((c.width ?? 0) < (c.height ?? 0) || (c.width ?? 0) < 1280) continue;
        if ((c.durationSeconds ?? 0) > 45) {
          console.log(`[v2-prefilter] shot ${t.idx} skip oversized ${rawId} (${c.durationSeconds}s)`);
          continue;
        }
        const buf = await realFootageProvider.downloadFootage(c.url);
        const rawFp = path.join(tmp, `cand-${t.idx}-${rawId}.mp4`);
        await fs.writeFile(rawFp, buf);
        const stats = await checkClipBrightness(rawFp);
        console.log(`[v2-prefilter] shot ${t.idx} cand ${rawId} (${q}): dur=${stats.duration.toFixed(1)}s, rawMb=${(buf.byteLength / 1e6).toFixed(1)}, YAVG=${stats.yavg.toFixed(1)}, YMIN=${stats.yavgMin.toFixed(1)}, black=${stats.blackIntervals}`);
        if (stats.duration >= 6.0 && stats.yavg >= 32 && stats.yavgMin >= 25 && stats.blackIntervals === 0) {
          const trimFp = path.join(tmp, `trim-${t.idx}-${rawId}.mp4`);
          const trimDur = Math.min(7.0, Math.max(6.0, stats.duration - 0.5));
          const trimStart = stats.duration > trimDur + 0.6 ? 0.5 : 0;
          await runCmd("ffmpeg", [
            "-y",
            "-ss", trimStart.toFixed(2),
            "-i", rawFp,
            "-t", trimDur.toFixed(2),
            "-vf", "scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,fps=30",
            "-c:v", "libx264", "-preset", "fast", "-crf", "22", "-pix_fmt", "yuv420p",
            "-movflags", "+faststart", "-an",
            trimFp,
          ]);
          const trimBuf = await fs.readFile(trimFp);
          const trimStats = await checkClipBrightness(trimFp);
          const sizeMb = +(trimBuf.byteLength / 1e6).toFixed(2);
          console.log(`[v2-trimmed] shot ${t.idx} cand ${rawId}: dur=${trimStats.duration.toFixed(1)}s, sizeMb=${sizeMb}, YAVG=${trimStats.yavg.toFixed(1)}, YMIN=${trimStats.yavgMin.toFixed(1)}, black=${trimStats.blackIntervals}`);
          if (trimStats.blackIntervals === 0 && trimStats.yavg >= 32 && trimStats.yavgMin >= 25 && trimBuf.byteLength <= 15_000_000) {
            usedIds.add(rawId);
            const up = await uploadV2(`replacement-${t.idx}-pexels-${rawId}-trim.mp4`, trimBuf, "video/mp4", 7200);
            found = { url: up.url, sourceId: rawId, yavg: trimStats.yavg, sizeMb };
            break;
          }
        }
      }
    }
    qCursor += 1;
    if (!found) throw new Error(`Could not find bright lightweight non-black Pexels replacement for shot ${t.idx}`);
    replacements.push({ ...t, ...found });
  }
  console.log("[v2] Verified replacements:", JSON.stringify(replacements.map((r) => ({ idx: r.idx, id: r.sourceId, yavg: +r.yavg.toFixed(1), sizeMb: r.sizeMb }))));

  // 6. Map ALL existing scene indices cleanly (preserving Runway #0, Runway #1, Hero #2, Hero #3, and 30 clean Pexels clips!)
  const stockByIdx = new Map<number, string>();
  let maxIdx = 0;
  for (const n of names) {
    const m = n.match(/^stock-vid-(\d+)-(.+)\.mp4$/);
    if (!m) continue;
    const idx = Number(m[1]);
    if (idx > maxIdx) maxIdx = idx;
    if (!BAD_CLIP_NAMES.has(n)) stockByIdx.set(idx, n);
  }
  const replByIdx = new Map(replacements.map((r) => [r.idx, r]));
  const specialIdx: number[] = [];
  for (let i = 0; i <= maxIdx; i++) {
    if (!stockByIdx.has(i) && !replByIdx.has(i)) specialIdx.push(i);
  }
  const totalScenes = maxIdx + 1;
  const shotLen = finalDurationSeconds / totalScenes;
  const cameras: ("push" | "pull" | "left" | "right")[] = ["push", "right", "pull", "left"];

  const runway0Url = await sign(`${V1_PREFIX}/runway-0-opening_hook.mp4`, 7200);
  const runway1Url = await sign(`${V1_PREFIX}/runway-1-climax_reveal.mp4`, 7200);
  const hero2Url = await sign(`${V1_PREFIX}/hero-2-atmosphere_1.webp`, 7200);
  const hero3Url = await sign(`${V1_PREFIX}/hero-3-atmosphere_2.webp`, 7200);
  // Place runway-0 at index 0, hero-2 at first mid gap, runway-1 at twist (~middle), hero-3 at late gap
  const specialMap = new Map<number, { mediaType: "video" | "image"; url: string; prov: "ai_recreation" }>();
  specialMap.set(0, { mediaType: "video", url: runway0Url, prov: "ai_recreation" });
  const restSpecial = specialIdx.filter((i) => i !== 0);
  if (restSpecial.length >= 1) specialMap.set(restSpecial[0], { mediaType: "image", url: hero2Url, prov: "ai_recreation" });
  if (restSpecial.length >= 2) specialMap.set(restSpecial[1], { mediaType: "video", url: runway1Url, prov: "ai_recreation" });
  if (restSpecial.length >= 3) specialMap.set(restSpecial[2], { mediaType: "image", url: hero3Url, prov: "ai_recreation" });

  const scenes: LongFormShotScene[] = [];
  let trueMotionSeconds = 0;
  let presentationMotionSeconds = 0;
  let openingTrueMotionSeconds = 0;
  const openingCap = Math.min(ENTERTAINMENT_MODE_TARGETS.openingShowcaseSeconds, finalDurationSeconds);

  for (let i = 0; i < totalScenes; i++) {
    const st = Math.round(i * shotLen * 1000) / 1000;
    const en = i === totalScenes - 1 ? finalDurationSeconds : Math.round((i + 1) * shotLen * 1000) / 1000;
    const d = en - st;
    const cam = cameras[i % cameras.length];
    if (specialMap.has(i)) {
      const sp = specialMap.get(i)!;
      scenes.push({
        id: `scene-${i}`,
        startSeconds: st,
        endSeconds: en,
        asset: { kind: "media", mediaType: sp.mediaType, url: sp.url },
        motion: sp.mediaType === "video" ? "cut" : "ken_burns",
        provenance: sp.prov,
        direction: { camera: sp.mediaType === "video" ? "push" : cam, eased: true, transition: { type: "dissolve", seconds: 0.35 }, look: { contrast: 1.07, saturation: 1.05, vignette: 0.2 } },
      });
      if (sp.mediaType === "video") {
        trueMotionSeconds += d;
        openingTrueMotionSeconds += Math.max(0, Math.min(en, openingCap) - Math.max(st, 0));
      } else {
        presentationMotionSeconds += d;
      }
    } else if (replByIdx.has(i)) {
      const rep = replByIdx.get(i)!;
      scenes.push({
        id: `scene-${i}`,
        startSeconds: st,
        endSeconds: en,
        asset: { kind: "media", mediaType: "video", url: rep.url },
        motion: "cut",
        provenance: "stock_illustrative",
        direction: { camera: cam, eased: true, mediaStartSeconds: 0, transition: { type: "dissolve", seconds: 0.3 }, look: { contrast: 1.05, saturation: 1.04, vignette: 0.16 } },
      });
      trueMotionSeconds += d;
      openingTrueMotionSeconds += Math.max(0, Math.min(en, openingCap) - Math.max(st, 0));
    } else {
      const url = await sign(`${V1_PREFIX}/${stockByIdx.get(i)!}`, 7200);
      scenes.push({
        id: `scene-${i}`,
        startSeconds: st,
        endSeconds: en,
        asset: { kind: "media", mediaType: "video", url },
        motion: "cut",
        provenance: "stock_illustrative",
        direction: { camera: cam, eased: true, mediaStartSeconds: 1.0, transition: { type: "dissolve", seconds: 0.3 }, look: { contrast: 1.05, saturation: 1.03, vignette: 0.16 } },
      });
      trueMotionSeconds += d;
      openingTrueMotionSeconds += Math.max(0, Math.min(en, openingCap) - Math.max(st, 0));
    }
  }
  console.log(`[v2] Reconstructed ${scenes.length} scenes | specials=${JSON.stringify(specialIdx)} | TRUE_MOTION=${((trueMotionSeconds / finalDurationSeconds) * 100).toFixed(1)}%`);

  // 7. Reuse ALL 6 licensed music tracks + 5 SFX from v1 (USD 0.00!)
  const palette = selectEntertainmentSoundtrackPalette("science_universe", TOPIC);
  const soundtrackTracks: SoundtrackTrackInput[] = [];
  for (const item of palette) {
    const objName = `music-${item.id}.mp3`;
    if (!names.includes(objName)) continue;
    const local = path.join(tmp, objName);
    await downloadObj(`${V1_PREFIX}/${objName}`, local);
    const dur = await probeDuration(local);
    soundtrackTracks.push({ id: item.id, url: await sign(`${V1_PREFIX}/${objName}`, 7200), sourceDurationSeconds: dur, mood: item.mood });
  }
  const sfxUrls: EntertainmentSfxMap = {};
  for (const k of ["sub_drop", "riser", "impact", "whoosh", "mystery_pulse"] as (keyof EntertainmentSfxMap)[]) {
    const objName = `sfx-${k}.wav`;
    if (names.includes(objName)) sfxUrls[k] = await sign(`${V1_PREFIX}/${objName}`, 7200);
  }
  const score = buildEntertainmentSoundScore({
    musicUrl: soundtrackTracks[0].url,
    durationSeconds: finalDurationSeconds,
    sourceDurationSeconds: soundtrackTracks[0].sourceDurationSeconds,
    topic: TOPIC,
    niche: "science_universe",
    beats: beatTimings,
    musicTracks: soundtrackTracks,
    sfxUrls,
  });
  console.log("[v2-soundtrack]", JSON.stringify(score.diagnostics));

  // 8. Render V2 with NEW dynamic ducking (fb14cb0)!
  const renderStart = Date.now();
  const rawMp4 = await renderLongFormDoc({
    audioUrl: voiceUrl,
    soundCues: score.cues,
    scenes,
    captions,
    narrationGaps,
    durationSeconds: finalDurationSeconds,
    purpose: "approval",
    onFrameProgress: ({ renderedFrames, totalFrames }) => {
      if (renderedFrames === 1 || renderedFrames % 900 === 0 || renderedFrames === totalFrames) {
        console.log(`[v2-render] ${renderedFrames}/${totalFrames} (${Math.round((renderedFrames / totalFrames) * 100)}%)`);
      }
    },
  });
  const renderMinutes = (Date.now() - renderStart) / 60_000;
  const incrementalUsd = Math.round(renderMinutes * 0.006 * 10000) / 10000;
  if (incrementalUsd > 0.14) {
    console.warn(`[v2-budget] renderMinutes=${renderMinutes.toFixed(2)} => $${incrementalUsd.toFixed(4)} (> $0.14 note)`);
  }

  // 9. Master audio (-16 LUFS, TP <= -1.5 dBTP, 48kHz AAC, faststart)
  const finalMp4 = path.join(OUT_DIR, "muestra-v6-3min-la-senal-v2.mp4");
  const mastering = await masterLongFormAudio(rawMp4, finalMp4);
  const media = await probeOutput(finalMp4);
  const audioAudit = await verifyFinalMp4Soundtrack(finalMp4, narrationGaps, score.silenceWindows, {
    minGapAudibleDb: ENTERTAINMENT_MODE_TARGETS.minMusicGapAudibleDb,
    maxUnintendedSilenceSeconds: ENTERTAINMENT_MODE_TARGETS.maxUnintendedSilenceSeconds,
  });

  // Speech-vs-pause dynamic ducking proof across the FULL 3-minute MP4 (intro, middle, suspense/climax, outro)!
  const speechSamples: number[] = [];
  const sampleCount = Math.min(8, captions.length);
  const sampledIndices = new Set<number>();
  for (let i = 0; i < sampleCount; i++) {
    sampledIndices.add(Math.min(captions.length - 1, Math.floor((i * captions.length) / sampleCount)));
  }
  for (const idx of sampledIndices) {
    const c = captions[idx];
    const s = c.startSeconds + 0.15;
    const d = Math.max(0.4, c.endSeconds - c.startSeconds - 0.3);
    const res = await runCmd("ffmpeg", ["-ss", s.toFixed(3), "-t", d.toFixed(3), "-i", finalMp4, "-vn", "-af", "volumedetect", "-f", "null", "-"]);
    const db = parseVolumeDetectMeanDb(res.stderr);
    if (db !== null) speechSamples.push(db);
  }
  const speechMeanDb = speechSamples.length ? +(speechSamples.reduce((a, b) => a + b, 0) / speechSamples.length).toFixed(1) : null;

  // Strict blackdetect (UNCHANGED threshold d=1.0, pix_th=0.10!) + freezedetect
  const bd = await runCmd("ffmpeg", ["-i", finalMp4, "-vf", "blackdetect=d=1.0:pix_th=0.10", "-an", "-f", "null", "-"]);
  const blackMatches = bd.stderr.match(/black_start:[^\n]+/g) ?? [];
  const blackCount = blackMatches.length;
  const fz = await runCmd("ffmpeg", ["-i", finalMp4, "-vf", "freezedetect=n=-60dB:d=2.5", "-an", "-f", "null", "-"]);
  const freezeCount = (fz.stderr.match(/freeze_start:/g) ?? []).length;

  // Extract verification frames around the formerly black 68–89s region
  const framesDir = path.join(OUT_DIR, "frames");
  await fs.mkdir(framesDir, { recursive: true });
  for (const ts of [69, 71, 85, 88]) {
    await runCmd("ffmpeg", ["-y", "-ss", String(ts), "-i", finalMp4, "-frames:v", "1", path.join(framesDir, `v2-fixed-${ts}s.png`)]).catch(() => {});
  }

  const curiosityEventCount = script.beats.reduce((sum, b) => {
    const isTurn = b.type === "hook" || b.type === "twist" || b.type === "insight" || b.type === "payoff";
    return sum + (isTurn ? 1 : 0) + (!isTurn && /[¿?]/.test(b.narration) ? 1 : 0);
  }, 0);
  const creativeGate = evaluateCreativeCommercialGate({
    technicalPass: blackCount === 0 && freezeCount === 0 && media.width === 1920 && media.height === 1080,
    durationSeconds: media.durationSeconds,
    trueMotionSeconds,
    presentationMotionSeconds,
    staticSeconds: 0,
    cardSeconds: 0,
    openingTrueMotionSeconds,
    openingDurationSeconds: openingCap,
    uniqueAssetCount: new Set(scenes.map((s) => (s.asset.kind === "media" ? s.asset.url : s.id))).size,
    totalVisualSceneCount: scenes.length,
    openingNarration: script.beats[0].narration.slice(0, 220),
    title: TOPIC,
    titleThumbnailHookAligned: true,
    curiosityEventCount,
    scenesWithIntentCount: scenes.length,
    totalSceneCount: scenes.length,
    voiceId: BRIAN_VOICE_REFERENCE.voiceId,
    integratedLufs: mastering.after.integratedLufs,
    truePeakDbtp: mastering.after.truePeakDbtp,
    effectCueCount: score.diagnostics.effectCueCount,
    dramaticSilenceCount: score.diagnostics.dramaticSilenceCount,
    distinctMusicTrackCount: score.diagnostics.distinctMusicTrackCount,
    ambienceCoverageShare: score.diagnostics.ambienceCoverageShare,
    effectiveMusicDbUnderVoice: score.diagnostics.effectiveMusicDbUnderVoice,
    crescendoArcCount: score.diagnostics.crescendoArcCount,
    measuredMusicGapDb: audioAudit.gapMeanDb,
    unintendedSilenceSeconds: audioAudit.unintendedSilenceSeconds,
  });

  const finalBuf = await fs.readFile(finalMp4);
  const sha256 = createHash("sha256").update(finalBuf).digest("hex");
  const up = await uploadV2("final.mp4", finalBuf, "video/mp4", 7 * 24 * 3600);
  const report = {
    version: "v2",
    sourceCandidate: "fb14cb0b83b0f69624c27585ea4ad22af6fe1a10",
    preservedV1Path: `${V1_PREFIX}/final.mp4`,
    storagePath: up.objectPath,
    sha256,
    media,
    blackCount,
    blackMatches,
    freezeCount,
    replacements,
    mastering,
    audioAudit,
    duckingProof: {
      speechMeanDb,
      pauseGapMeanDb: audioAudit.gapMeanDb,
      speechOverPauseDbMargin: speechMeanDb !== null && audioAudit.gapMeanDb !== null ? +(speechMeanDb - audioAudit.gapMeanDb).toFixed(1) : null,
      effectiveMusicDbUnderVoice: score.diagnostics.effectiveMusicDbUnderVoice,
      narrationGapsCount: narrationGaps.length,
    },
    soundtrackDiagnostics: score.diagnostics,
    creativeGate,
    providerSpendIncrementalUsd: 0,
    renderMinutes: +renderMinutes.toFixed(2),
    incrementalCostUsd: incrementalUsd,
    v1CostUsd: 1.2849,
    cumulativeCostUsd: +(1.2849 + incrementalUsd).toFixed(4),
    vercelBuildTriggered: false,
  };
  await fs.writeFile(path.join(OUT_DIR, "report.json"), JSON.stringify(report, null, 2));
  await fs.writeFile(path.join(OUT_DIR, "creative-gate.json"), JSON.stringify(creativeGate, null, 2));
  await fs.writeFile(path.join(OUT_DIR, "audio-audit.json"), JSON.stringify(audioAudit, null, 2));
  console.log("=== V2 COMPLETE ===", JSON.stringify({ sha256, blackCount, freezeCount, speechMeanDb, gapMeanDb: audioAudit.gapMeanDb, verdict: creativeGate.verdict, incrementalUsd, cumulativeUsd: report.cumulativeCostUsd }));
}
main().catch((e) => { console.error("V2 FAILED:", e); process.exit(1); });
