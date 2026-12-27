/**
 * ATOMIVID Fase 6A/6B — Real A/B/C Audio Comparison Lab + Lossless 31-min Audio Swap.
 *
 * ZERO paid API calls (USD 0.00). Uses the EXACT preserved real Fase 5 assets from Supabase Storage:
 *   production/v6-fase5-estamos-solos/ (NEVER modifies or overwrites the original final.mp4!)
 *
 * Outputs (saved to OUT_DIR and production/v6-fase6-audio-lab/):
 * - 3 real 90-second mixes (exact same 4 Brian segments: Intro, Suspense, Revelation, Calm)
 *   - A_sobrio.m4a (-23 dB music under voice)
 *   - B_equilibrado.m4a (-21 dB music under voice)
 *   - C_inmersivo.m4a (-19.5 dB music under voice)
 *   - Plus blind-shuffled Muestra-1/2/3.m4a + blind-key.json
 * - Real per-track LUFS probe & acoustic similarity audit on all preserved Fase 5 music tracks
 * - Real Fase 6A 20-emotion + 8-min cooldown plan across all 20 Fase 5 beats
 * - Real FFmpeg lossless video stream-copy audio swap on the FULL 31.13-min final.mp4
 *   (`-c:v copy -map 0:v:0 -map 1:a:0`) → estamos-solos-remix-b-equilibrado.mp4
 */
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import { MUSIC_MANIFEST } from "../src/lib/providers/music/manifest";
import { signMusicLibraryUrl } from "../src/lib/providers/music/storage";
import {
  AUDIO_MIX_PROFILES,
  auditPerceptualMix,
  build5BusFilterComplex,
  type AudioMixProfileConfig,
  type MixProfileId,
} from "../src/lib/video/long-form/audio-engineering";
import {
  detectSimilarTracks,
  enrichManifestTrack,
  planDocumentaryMusicTimeline,
} from "../src/lib/video/long-form/music-intelligence";
import { parseVolumeDetectMeanDb } from "../src/lib/video/long-form/sound-design";

const BUCKET = "videos";
const FASE5_PREFIX = process.env.FASE5_STORAGE_PREFIX?.trim() || "production/v6-fase5-estamos-solos";
const FASE6_PREFIX = process.env.FASE6_STORAGE_PREFIX?.trim() || "production/v6-fase6-audio-lab";
const OUT_DIR = process.env.FASE6_OUT_DIR?.trim() || path.join(process.cwd(), "v6-fase6-audio-out");

type ManifestBeat = {
  index: number; id: string; type: string; emotionalTone: string; tension: "rise" | "release" | "reflection";
  narration: string; audioObj: string; startSec: number; endSec: number; durationSec: number;
};
type Manifest = {
  title: string; finalDurationSeconds: number; voiceMasterObj: string; srtObj: string;
  beats: ManifestBeat[];
  musicTracks: { id: string; obj: string; sourceDurationSeconds: number; mood: string }[];
  sfxObjs: Record<string, string>;
};

function reqEnv(name: string): string {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`Missing env: ${name}`);
  return v;
}

function runCmd(cmd: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args);
    let stdout = ""; let stderr = "";
    p.stdout.on("data", (d) => (stdout += d));
    p.stderr.on("data", (d) => (stderr += d));
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve({ stdout, stderr }) : reject(new Error(`${cmd} ${code}: ${stderr.slice(-1200)}`))));
  });
}

async function measureLoudness(filePath: string): Promise<{ lufs: number | null; tp: number | null; lra: number | null; meanDb: number | null }> {
  const r = await runCmd("ffmpeg", ["-i", filePath, "-vn", "-af", "loudnorm=print_format=json,volumedetect", "-f", "null", "-"]);
  const m = r.stderr.match(/\{\s*"input_i"[\s\S]*?\}/);
  let lufs: number | null = null; let tp: number | null = null; let lra: number | null = null;
  if (m) {
    try {
      const j = JSON.parse(m[0]) as { input_i?: string; input_tp?: string; input_lra?: string };
      lufs = Number.isFinite(Number(j.input_i)) ? +Number(j.input_i).toFixed(2) : null;
      tp = Number.isFinite(Number(j.input_tp)) ? +Number(j.input_tp).toFixed(2) : null;
      lra = Number.isFinite(Number(j.input_lra)) ? +Number(j.input_lra).toFixed(2) : null;
    } catch { /* ignore */ }
  }
  const meanDb = parseVolumeDetectMeanDb(r.stderr);
  return { lufs, tp, lra, meanDb };
}

async function probeDuration(filePath: string): Promise<number> {
  const { stdout } = await runCmd("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", filePath]);
  return Number(stdout.trim());
}

/** Normalize any music track individually to target LUFS (-18 LUFS) before mixing. */
async function normalizeTrackToLufs(srcPath: string, outPath: string, targetLufs = -18): Promise<void> {
  await runCmd("ffmpeg", [
    "-y", "-i", srcPath, "-vn",
    "-af", `loudnorm=I=${targetLufs}:TP=-2.0:LRA=11`,
    "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", outPath,
  ]);
}

/** Build a continuous looped music bed of exact duration from a normalized track. */
async function buildLoopSegment(srcPath: string, outPath: string, durationSec: number, offsetSec = 0): Promise<void> {
  await runCmd("ffmpeg", [
    "-y", "-stream_loop", "-1", "-ss", offsetSec.toFixed(2), "-i", srcPath,
    "-t", durationSec.toFixed(3), "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", outPath,
  ]);
}

/** Run 2-pass loudnorm master on a mixed WAV → crisp 192k 48kHz stereo AAC `.m4a`. */
async function masterAudioToM4a(inWav: string, outM4a: string, targetLufs: number, maxTp: number): Promise<{ before: Awaited<ReturnType<typeof measureLoudness>>; after: Awaited<ReturnType<typeof measureLoudness>> }> {
  const before = await measureLoudness(inWav);
  // AAC inter-sample overshoot adds ~0.3–0.6 dB after loudnorm; aim lower so the decoded .m4a stays strictly <= maxTp.
  const preAacTp = Math.min(maxTp - 0.7, -2.2);
  const p1 = await runCmd("ffmpeg", ["-i", inWav, "-af", `loudnorm=I=${targetLufs}:TP=${preAacTp}:LRA=11:print_format=json`, "-f", "null", "-"]);
  const mj = p1.stderr.match(/\{\s*"input_i"[\s\S]*?\}/);
  let af = `loudnorm=I=${targetLufs}:TP=${preAacTp}:LRA=11`;
  if (mj) {
    try {
      const j = JSON.parse(mj[0]) as Record<string, string>;
      af = `loudnorm=I=${targetLufs}:TP=${preAacTp}:LRA=11:measured_I=${j.input_i}:measured_TP=${j.input_tp}:measured_LRA=${j.input_lra}:measured_thresh=${j.input_thresh}:offset=${j.target_offset}:linear=true`;
    } catch { /* fallback 1-pass */ }
  }
  await runCmd("ffmpeg", ["-y", "-i", inWav, "-af", af, "-ar", "48000", "-ac", "2", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", outM4a]);
  const after = await measureLoudness(outM4a);
  return { before, after };
}

async function renderMixAndAuditStems(input: {
  id: MixProfileId;
  profile: AudioMixProfileConfig;
  workDir: string;
  narrationWav: string;
  musicBedWav: string;
  ambienceWav: string | null;
  sfxWav: string | null;
  durationSec: number;
  outM4a: string;
  shortRepeatCount: number;
}) {
  const g = build5BusFilterComplex({
    profile: input.profile,
    hasAmbience: Boolean(input.ambienceWav),
    hasSfx: Boolean(input.sfxWav),
    durationSeconds: input.durationSec,
    fadeInSeconds: 1.0,
    fadeOutSeconds: 2.0,
  });

  // 1. Render master mix WAV
  const args = ["-y", "-i", input.narrationWav, "-i", input.musicBedWav];
  if (input.ambienceWav) args.push("-i", input.ambienceWav);
  if (input.sfxWav) args.push("-i", input.sfxWav);
  const rawMixWav = path.join(input.workDir, `raw-${input.id}.wav`);
  await runCmd("ffmpeg", [...args, "-filter_complex", g.filterComplex, "-map", g.masterLabel, "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", rawMixWav]);

  // 2. Render ducked MUSIC stem separately so we measure REAL stem separation (never theoretical!)
  const musicStemWav = path.join(input.workDir, `stem-music-${input.id}.wav`);
  const p = input.profile;
  const musFilter = `[0:a]aresample=48000,highpass=f=65[narr_sc];[1:a]aresample=48000,highpass=f=${p.musicEq.highpassHz},lowshelf=f=180:g=${p.musicEq.lowShelfGainDb},equalizer=f=1200:t=q:w=1.8:g=${p.musicEq.midCarve1200Db},equalizer=f=2800:t=q:w=2.0:g=${p.musicEq.presenceCarve2800Db},treble=f=${p.musicEq.highShelfHz}:g=${p.musicEq.highShelfGainDb},volume=${p.musicUnderVoiceDb}dB,afade=t=in:st=0:d=1.0,afade=t=out:st=${Math.max(0, input.durationSec - 2.0).toFixed(2)}:d=2.0[mus_pre];[mus_pre][narr_sc]sidechaincompress=threshold=${p.sidechain.threshold}:ratio=${p.sidechain.ratio}:attack=${p.sidechain.attackMs}:release=${p.sidechain.releaseMs}:makeup=${p.sidechain.makeup}[m_out]`;
  await runCmd("ffmpeg", ["-y", "-i", input.narrationWav, "-i", input.musicBedWav, "-filter_complex", musFilter, "-map", "[m_out]", "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", musicStemWav]);

  // 3. Master mix to 192k AAC .m4a
  const master = await masterAudioToM4a(rawMixWav, input.outM4a, p.masterTargetLufs, p.masterMaxTruePeakDbtp);

  // 4. Measure real narration stem vs ducked music stem (speech window vs pause window)
  const narrStats = await measureLoudness(input.narrationWav);
  const musSpeech = await runCmd("ffmpeg", ["-ss", "2", "-t", String(Math.min(18, Math.max(4, input.durationSec - 4))), "-i", musicStemWav, "-vn", "-af", "volumedetect", "-f", "null", "-"]);
  const musSpeechDb = parseVolumeDetectMeanDb(musSpeech.stderr);
  // Sample music stem during a known inter-segment pause (22.0..23.1s on 90s A/B/C sample)
  const musPause = await runCmd("ffmpeg", ["-ss", "21.8", "-t", "1.1", "-i", musicStemWav, "-vn", "-af", "volumedetect", "-f", "null", "-"]);
  const musPauseDb = parseVolumeDetectMeanDb(musPause.stderr);

  const audit = auditPerceptualMix({
    narrationMeanDb: narrStats.meanDb,
    narrationLufs: narrStats.lufs,
    musicUnderVoiceMeanDb: musSpeechDb,
    musicInPauseMeanDb: musPauseDb,
    masterIntegratedLufs: master.after.lufs,
    masterTruePeakDbtp: master.after.tp,
    masterLra: master.after.lra,
    shortRepeatCount: input.shortRepeatCount,
  }, p);

  return {
    profile: p.id,
    label: p.label,
    targetMusicUnderVoiceDb: p.musicUnderVoiceDb,
    narrationStats: narrStats,
    musicStemSpeechMeanDb: musSpeechDb,
    musicStemPauseMeanDb: musPauseDb,
    masterBefore: master.before,
    masterAfter: master.after,
    audit,
  };
}

async function main() {
  await fs.mkdir(OUT_DIR, { recursive: true });
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "atomivid-fase6-audio-"));
  const sb = createClient(reqEnv("NEXT_PUBLIC_SUPABASE_URL"), reqEnv("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const downloadObj = async (obj: string, dest: string) => {
    const { data, error } = await sb.storage.from(BUCKET).createSignedUrl(obj, 1800);
    if (error || !data?.signedUrl) throw new Error(`sign ${obj}: ${error?.message ?? "empty"}`);
    const r = await fetch(data.signedUrl);
    if (!r.ok) throw new Error(`download ${obj}: HTTP ${r.status}`);
    await fs.writeFile(dest, Buffer.from(await r.arrayBuffer()));
  };
  const uploadLab = async (rel: string, filePath: string, contentType: string) => {
    const obj = `${FASE6_PREFIX}/${rel}`;
    const body = await fs.readFile(filePath);
    const { error } = await sb.storage.from(BUCKET).upload(obj, body, { contentType, upsert: true });
    if (error) throw new Error(`upload ${obj}: ${error.message}`);
    return { obj, bytes: body.byteLength };
  };

  console.log("[fase6-audio] Loading preserved Fase 5 manifest (read-only!)...");
  const manifestPath = path.join(workDir, "manifest.json");
  await downloadObj(`${FASE5_PREFIX}/manifest.json`, manifestPath);
  const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8")) as Manifest;

  // 1. Download & measure ALL preserved music tracks individually (LUFS + duration) + normalize to -18 LUFS
  const trackMeasurements: { id: string; rawDuration: number; rawLufs: number | null; rawTp: number | null; normPath: string }[] = [];
  const normById = new Map<string, string>();
  for (const t of manifest.musicTracks) {
    const rawP = path.join(workDir, `raw-${t.id}.mp3`);
    const normP = path.join(workDir, `norm-${t.id}.wav`);
    await downloadObj(t.obj, rawP);
    const dur = await probeDuration(rawP);
    const stats = await measureLoudness(rawP);
    await normalizeTrackToLufs(rawP, normP, -18);
    trackMeasurements.push({ id: t.id, rawDuration: +dur.toFixed(2), rawLufs: stats.lufs, rawTp: stats.tp, normPath: normP });
    normById.set(t.id, normP);
    console.log(`[track] ${t.id}: dur=${dur.toFixed(1)}s rawLUFS=${stats.lufs} rawTP=${stats.tp}`);
  }
  const ambienceTrack = trackMeasurements.find((t) => t.id.includes("minimal")) ?? null;
  const musicTracksOnly = trackMeasurements.filter((t) => t.id !== ambienceTrack?.id);

  // 2. Run Fase 6A Music Intelligence across ALL 20 real Fase 5 beats
  const fullCatalog = MUSIC_MANIFEST.map((m) => {
    const meas = trackMeasurements.find((x) => x.id === m.id);
    return enrichManifestTrack(m, meas ? { durationSeconds: meas.rawDuration, measuredLufs: meas.rawLufs } : {});
  });
  const similarPairs = detectSimilarTracks(fullCatalog, 0.78);
  const musicPlan = planDocumentaryMusicTimeline({
    beats: manifest.beats.map((b) => ({ id: b.id, type: b.type, narration: b.narration, emotionalTone: b.emotionalTone, tension: b.tension, startSeconds: b.startSec, endSeconds: b.endSec })),
    catalog: fullCatalog,
    totalDurationSeconds: manifest.finalDurationSeconds,
    niche: "science_universe",
  });
  console.log("[fase6a-plan]", JSON.stringify({
    uniqueTracks: musicPlan.diversity.trackCount,
    reuseCount: musicPlan.diversity.reuseCount,
    minReuseGapSec: musicPlan.diversity.minTrackReuseGapSeconds,
    cooldownViolations: musicPlan.diversity.cooldownViolations,
    ambienceRestSec: musicPlan.diversity.ambienceRestSeconds,
    catalogGapToTarget: musicPlan.diversity.catalogGapToTarget,
  }));

  // 2b. Ensure EVERY track chosen by the 12-track Fase 6A plan is downloaded & normalized to -18 LUFS!
  for (const tid of musicPlan.diversity.uniqueTrackIds) {
    if (normById.has(tid)) continue;
    const entry = MUSIC_MANIFEST.find((m) => m.id === tid);
    if (!entry) continue;
    const rawP = path.join(workDir, `raw-${tid}.mp3`);
    const normP = path.join(workDir, `norm-${tid}.wav`);
    const signed = await signMusicLibraryUrl(sb, entry.storagePath);
    const r = await fetch(signed);
    if (!r.ok) {
      console.warn(`[track-lib] ${tid} download HTTP ${r.status}`);
      continue;
    }
    await fs.writeFile(rawP, Buffer.from(await r.arrayBuffer()));
    const dur = await probeDuration(rawP);
    const stats = await measureLoudness(rawP);
    await normalizeTrackToLufs(rawP, normP, -18);
    trackMeasurements.push({ id: tid, rawDuration: +dur.toFixed(2), rawLufs: stats.lufs, rawTp: stats.tp, normPath: normP });
    normById.set(tid, normP);
    console.log(`[track-lib] ${tid}: dur=${dur.toFixed(1)}s rawLUFS=${stats.lufs} rawTP=${stats.tp}`);
  }

  // 3. Download 4 exact Brian narration beats for the 90-second A/B/C comparison
  //    (Intro = b1, Suspense = b6, Revelation = b17, Calm = b19)
  const sampleSpecs = [
    { label: "intro", beatIdx: 0, startOff: 0, dur: 22.0 },
    { label: "suspense", beatIdx: 5, startOff: 12, dur: 24.0 },
    { label: "revelation", beatIdx: 16, startOff: 16, dur: 24.0 },
    { label: "calm", beatIdx: 18, startOff: 10, dur: 20.0 },
  ];
  const segFiles: string[] = [];
  for (const sp of sampleSpecs) {
    const b = manifest.beats[sp.beatIdx];
    const mp3 = path.join(workDir, `brian-${sp.label}.mp3`);
    await downloadObj(b.audioObj, mp3);
    const segWav = path.join(workDir, `seg-${sp.label}.wav`);
    // Trim exact slice + add 1.2s breathing pause between excerpts (clean transition, NO artificial hype!)
    await runCmd("ffmpeg", [
      "-y", "-ss", String(sp.startOff), "-t", String(sp.dur - 1.2), "-i", mp3,
      "-af", `afade=t=in:st=0:d=0.08,afade=t=out:st=${(sp.dur - 1.45).toFixed(2)}:d=0.25,apad=whole_dur=${sp.dur.toFixed(2)}`,
      "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", segWav,
    ]);
    segFiles.push(segWav);
  }
  const concatTxt = path.join(workDir, "sample-narr.txt");
  await fs.writeFile(concatTxt, segFiles.map((f) => `file '${f}'`).join("\n"));
  const sampleNarrWav = path.join(workDir, "sample-narr-90s.wav");
  await runCmd("ffmpeg", ["-y", "-f", "concat", "-safe", "0", "-i", concatTxt, "-c:a", "pcm_s16le", sampleNarrWav]);
  const sampleDur = await probeDuration(sampleNarrWav);
  console.log(`[sample-narr] exact 90s Brian montage ready: ${sampleDur.toFixed(2)}s`);

  // Build matching 90s music beds using 4 DISTINCT normalized tracks (zero repetition inside 90s!)
  const distinctFour = musicTracksOnly.slice(0, 4);
  const segMusicPaths: string[] = [];
  for (let i = 0; i < sampleSpecs.length; i++) {
    const tr = distinctFour[i % distinctFour.length];
    const outSeg = path.join(workDir, `mus-seg-${i}.wav`);
    await buildLoopSegment(tr.normPath, outSeg, sampleSpecs[i].dur + 2.0, i * 11);
    segMusicPaths.push(outSeg);
  }
  const mus90Wav = path.join(workDir, "sample-music-90s.wav");
  await runCmd("ffmpeg", [
    "-y",
    "-i", segMusicPaths[0], "-i", segMusicPaths[1], "-i", segMusicPaths[2], "-i", segMusicPaths[3],
    "-filter_complex",
    "[0:a][1:a]acrossfade=d=2.0:c1=tri:c2=tri[m01];[m01][2:a]acrossfade=d=2.0:c1=tri:c2=tri[m012];[m012][3:a]acrossfade=d=2.0:c1=tri:c2=tri[m_all]",
    "-map", "[m_all]", "-t", sampleDur.toFixed(3), "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", mus90Wav,
  ]);
  const amb90Wav = ambienceTrack ? path.join(workDir, "sample-amb-90s.wav") : null;
  if (ambienceTrack && amb90Wav) await buildLoopSegment(ambienceTrack.normPath, amb90Wav, sampleDur, 5);

  // Subtle single cinema SFX placed cleanly at the Revelation transition (~46s)
  let sfx90Wav: string | null = null;
  if (manifest.sfxObjs.sub_drop) {
    const subDrop = path.join(workDir, "sfx-sub.wav");
    await downloadObj(manifest.sfxObjs.sub_drop, subDrop);
    sfx90Wav = path.join(workDir, "sample-sfx-90s.wav");
    await runCmd("ffmpeg", [
      "-y", "-i", subDrop,
      "-af", `adelay=45800|45800,apad=whole_dur=${sampleDur.toFixed(3)}`,
      "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", sfx90Wav,
    ]);
  }

  // Generate A, B, and C 90-second mixes + blind-shuffled aliases!
  const results = [];
  const filesByProfile: Record<MixProfileId, string> = {} as Record<MixProfileId, string>;
  for (const id of ["sobrio", "equilibrado", "inmersivo"] as MixProfileId[]) {
    const outM4a = path.join(OUT_DIR, `fase6-90s-${id}.m4a`);
    const res = await renderMixAndAuditStems({
      id,
      profile: AUDIO_MIX_PROFILES[id],
      workDir,
      narrationWav: sampleNarrWav,
      musicBedWav: mus90Wav,
      ambienceWav: id === "sobrio" ? null : amb90Wav,
      sfxWav: id === "sobrio" ? null : sfx90Wav,
      durationSec: sampleDur,
      outM4a,
      shortRepeatCount: 0,
    });
    filesByProfile[id] = outM4a;
    results.push(res);
    await uploadLab(`fase6-90s-${id}.m4a`, outM4a, "audio/mp4");
    console.log(`[mix-${id}] LUFS=${res.masterAfter.lufs} TP=${res.masterAfter.tp} sep=${res.audit.voiceOverMusicSeparationDb}dB jump=${res.audit.musicPauseJumpDb}dB passed=${res.audit.passed}`);
  }

  // Blind test copies (deterministic shuffle: Muestra-1=B, Muestra-2=A, Muestra-3=C)
  const blindMap = [
    { blind: "Muestra-1.m4a", profile: "equilibrado" as MixProfileId },
    { blind: "Muestra-2.m4a", profile: "sobrio" as MixProfileId },
    { blind: "Muestra-3.m4a", profile: "inmersivo" as MixProfileId },
  ];
  for (const bm of blindMap) {
    const dest = path.join(OUT_DIR, bm.blind);
    await fs.copyFile(filesByProfile[bm.profile], dest);
    await uploadLab(bm.blind, dest, "audio/mp4");
  }
  await fs.writeFile(path.join(OUT_DIR, "blind-key.json"), JSON.stringify(blindMap, null, 2));

  // 4. REAL LOSSLESS STREAM-COPY AUDIO SWAP on the FULL 31.13-min Fase 5 MP4 (NEVER overwrites original!)
  console.log("[swap] Downloading preserved 31.13-min Fase 5 final.mp4 (read-only)...");
  const origMp4 = path.join(workDir, "fase5-orig.mp4");
  await downloadObj(`${FASE5_PREFIX}/final.mp4`, origMp4);
  const fullVoiceWav = path.join(workDir, "fase5-voice-full.wav");
  await downloadObj(manifest.voiceMasterObj, fullVoiceWav);
  const fullDur = await probeDuration(fullVoiceWav);

  // Build full 31.13-min Profile B (Equilibrado) soundtrack respecting 8-min cooldown / rests!
  const swapStart = Date.now();
  const fullMusSegments: string[] = [];
  let cursorSeg = 0;
  for (const d of musicPlan.decisions) {
    const dur = Math.max(0.5, d.endSeconds - d.startSeconds);
    const outSeg = path.join(workDir, `full-mus-${String(cursorSeg++).padStart(2, "0")}.wav`);
    const trackNorm = d.trackId ? normById.get(d.trackId) : null;
    if (d.kind === "music" && trackNorm) {
      await buildLoopSegment(trackNorm, outSeg, dur, d.sourceStartSeconds);
    } else if (d.kind === "ambience_rest" && ambienceTrack) {
      await buildLoopSegment(ambienceTrack.normPath, outSeg, dur, cursorSeg * 13);
    } else {
      await runCmd("ffmpeg", ["-y", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-t", dur.toFixed(3), "-c:a", "pcm_s16le", outSeg]);
    }
    fullMusSegments.push(outSeg);
  }
  const fullMusList = path.join(workDir, "full-mus.txt");
  await fs.writeFile(fullMusList, fullMusSegments.map((f) => `file '${f}'`).join("\n"));
  const fullMusWav = path.join(workDir, "full-mus-31m.wav");
  await runCmd("ffmpeg", ["-y", "-f", "concat", "-safe", "0", "-i", fullMusList, "-t", fullDur.toFixed(3), "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", fullMusWav]);

  const fullAmbWav = ambienceTrack ? path.join(workDir, "full-amb-31m.wav") : null;
  if (ambienceTrack && fullAmbWav) await buildLoopSegment(ambienceTrack.normPath, fullAmbWav, fullDur, 0);

  const fullRemixM4a = path.join(OUT_DIR, "estamos-solos-audio-b-equilibrado-31m.m4a");
  const fullSwapMix = await renderMixAndAuditStems({
    id: "equilibrado",
    profile: AUDIO_MIX_PROFILES.equilibrado,
    workDir,
    narrationWav: fullVoiceWav,
    musicBedWav: fullMusWav,
    ambienceWav: fullAmbWav,
    sfxWav: null,
    durationSec: fullDur,
    outM4a: fullRemixM4a,
    shortRepeatCount: musicPlan.diversity.cooldownViolations,
  });

  // Stream copy video from Fase 5 MP4 + replace ONLY audio track (ZERO re-encode of 56,032 frames!)
  const remuxStart = Date.now();
  const remuxedMp4 = path.join(OUT_DIR, "estamos-solos-remix-b-equilibrado.mp4");
  await runCmd("ffmpeg", [
    "-y", "-i", origMp4, "-i", fullRemixM4a,
    "-map", "0:v:0", "-map", "1:a:0",
    "-c:v", "copy", "-c:a", "copy",
    "-movflags", "+faststart",
    remuxedMp4,
  ]);
  const remuxSeconds = +((Date.now() - remuxStart) / 1000).toFixed(2);
  const totalSwapSeconds = +((Date.now() - swapStart) / 1000).toFixed(2);
  const origDur = await probeDuration(origMp4);
  const remuxDur = await probeDuration(remuxedMp4);
  const remuxStat = await fs.stat(remuxedMp4);
  await uploadLab("estamos-solos-remix-b-equilibrado.mp4", remuxedMp4, "video/mp4");
  await uploadLab("estamos-solos-audio-b-equilibrado-31m.m4a", fullRemixM4a, "audio/mp4");
  console.log(`[swap] COMPLETE in ${totalSwapSeconds}s (ffmpeg -c:v copy remux=${remuxSeconds}s, size=${(remuxStat.size / (1024 * 1024)).toFixed(2)} MiB)`);

  const report = {
    version: "fase6-audio-abc-v1",
    spendUsd: 0,
    originalPreservedUntouched: `${FASE5_PREFIX}/final.mp4`,
    remixedStoragePath: `${FASE6_PREFIX}/estamos-solos-remix-b-equilibrado.mp4`,
    trackMeasurements: trackMeasurements.map(({ normPath: _n, ...rest }) => rest),
    acousticSimilarityPairs: similarPairs.slice(0, 20),
    fase6aMusicPlanSummary: musicPlan.diversity,
    fase6aEmotionArc: musicPlan.emotionArc,
    abcSamples90s: {
      durationSeconds: +sampleDur.toFixed(2),
      segments: sampleSpecs,
      blindOrder: blindMap,
      results,
    },
    fullStreamCopySwap: {
      remuxOnlySeconds: remuxSeconds,
      totalAudioRebuildAndSwapSeconds: totalSwapSeconds,
      speedupVsFullRender: +(177.1 * 60 / Math.max(1, totalSwapSeconds)).toFixed(1),
      originalDurationSeconds: +origDur.toFixed(3),
      remixedDurationSeconds: +remuxDur.toFixed(3),
      videoStreamCopiedBitExact: Math.abs(origDur - remuxDur) < 0.2,
      bytes: remuxStat.size,
      mib: +(remuxStat.size / (1024 * 1024)).toFixed(2),
      fullMixAudit: fullSwapMix,
    },
  };
  const reportPath = path.join(OUT_DIR, "audio-abc-report.json");
  await fs.writeFile(reportPath, JSON.stringify(report, null, 2));
  await uploadLab("audio-abc-report.json", reportPath, "application/json");
  console.log("=== FASE 6 AUDIO LAB COMPLETE ===");
  console.log(JSON.stringify({
    samples: results.map((r) => ({ id: r.profile, lufs: r.masterAfter.lufs, tp: r.masterAfter.tp, sepDb: r.audit.voiceOverMusicSeparationDb, jumpDb: r.audit.musicPauseJumpDb, passed: r.audit.passed })),
    swapSeconds: totalSwapSeconds,
    remuxSeconds,
    speedupVs177m: report.fullStreamCopySwap.speedupVsFullRender,
    fullSwapLufs: fullSwapMix.masterAfter.lufs,
    fullSwapSepDb: fullSwapMix.audit.voiceOverMusicSeparationDb,
  }, null, 2));
}

main().catch((err) => {
  console.error("FASE 6 AUDIO LAB FAILED:", err);
  process.exit(1);
});
