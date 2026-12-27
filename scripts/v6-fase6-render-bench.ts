/**
 * ATOMIVID Fase 6C — Reproducible Render Profiler & Hybrid FFmpeg vs Remotion Benchmark.
 *
 * ZERO paid API calls (USD 0.00). Uses preserved real Fase 5 Full HD clips, Recraft stills, and Brian audio.
 * Compares on the exact same GitHub runner (ubuntu-latest, 4 vCPU / 16 GB RAM):
 *   1. Remotion baseline (`renderLongFormDoc`, `stageLocalAssets: true`) — 30 s
 *   2. FFmpeg hybrid `filter_complex` (`libx264 -preset veryfast -crf 22`) — 30 s, 90 s, 180 s
 *   3. FFmpeg pre-normalized shot concat + `-c copy` stitch (`-preset superfast -crf 22`) — 30 s, 90 s, 180 s
 *
 * Reports real wall times, speedup vs Fase 5's 177.1 min (5.69x realtime), CPU/RAM specs,
 * and honest projected end-to-end timings for Reels (30s/60s) and Long Form (5/10/15/30/60 min).
 */
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createClient } from "@supabase/supabase-js";
import { renderLongFormDoc } from "../src/lib/video/long-form/render";
import type { LongFormShotScene } from "../remotion/LongFormDoc";

const BUCKET = "videos";
const FASE5_PREFIX = process.env.FASE5_STORAGE_PREFIX?.trim() || "production/v6-fase5-estamos-solos";
const OUT_DIR = process.env.FASE6_BENCH_OUT_DIR?.trim() || path.join(process.cwd(), "v6-fase6-bench-out");
const FASE5_REAL_RATIO = 177.1 / (1867.797 / 60); // 5.689x realtime measured in run 52000715580

type Manifest = {
  finalDurationSeconds: number;
  voiceMasterObj: string;
  captions: { startSeconds: number; endSeconds: number; text: string }[];
  narrationGaps: { startSeconds: number; endSeconds: number }[];
  scenes: {
    id: string; startSeconds: number; endSeconds: number; mediaType: "video" | "image";
    obj: string; motion: "cut" | "ken_burns"; provenance: "ai_recreation" | "stock_illustrative";
    camera: "push" | "pull" | "left" | "right"; mediaStartSeconds?: number;
  }[];
};

type BenchRow = {
  engine: string;
  segmentSeconds: number;
  shots: number;
  wallSeconds: number;
  realtimeRatio: number;
  speedupVsFase5: number;
  outputMib: number;
  projected30mMinutes: number;
  projected60mMinutes: number;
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
    p.on("close", (code) => (code === 0 ? resolve({ stdout, stderr }) : reject(new Error(`${cmd} ${code}: ${stderr.slice(-1000)}`))));
  });
}

async function main() {
  await fs.mkdir(OUT_DIR, { recursive: true });
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "atomivid-fase6-bench-"));
  const sb = createClient(reqEnv("NEXT_PUBLIC_SUPABASE_URL"), reqEnv("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const downloadObj = async (obj: string, dest: string) => {
    const { data, error } = await sb.storage.from(BUCKET).createSignedUrl(obj, 1200);
    if (error || !data?.signedUrl) throw new Error(`sign ${obj}: ${error?.message ?? "empty"}`);
    const r = await fetch(data.signedUrl);
    if (!r.ok) throw new Error(`download ${obj}: HTTP ${r.status}`);
    await fs.writeFile(dest, Buffer.from(await r.arrayBuffer()));
  };

  const runnerInfo = {
    platform: os.platform(),
    arch: os.arch(),
    cpuModel: os.cpus()[0]?.model ?? "unknown",
    cpuCores: os.cpus().length,
    totalRamGiB: +(os.totalmem() / (1024 ** 3)).toFixed(2),
    freeRamGiB: +(os.freemem() / (1024 ** 3)).toFixed(2),
    fase5BaselineRatio: +FASE5_REAL_RATIO.toFixed(2),
    fase5Baseline31mMinutes: 177.1,
  };
  console.log("[bench] Runner:", JSON.stringify(runnerInfo));

  // Download manifest + first 180s worth of unique assets once
  const manifestPath = path.join(workDir, "manifest.json");
  await downloadObj(`${FASE5_PREFIX}/manifest.json`, manifestPath);
  const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8")) as Manifest;

  const benchScenes = manifest.scenes.filter((s) => s.startSeconds < 180);
  const uniqueObjs = new Set<string>([manifest.voiceMasterObj, ...benchScenes.map((s) => s.obj)]);
  const localByObj = new Map<string, string>();
  let idx = 0;
  const dlStart = Date.now();
  for (const obj of uniqueObjs) {
    const dest = path.join(workDir, `${String(idx++).padStart(3, "0")}-${path.posix.basename(obj).replace(/[^a-zA-Z0-9._-]/g, "-")}`);
    await downloadObj(obj, dest);
    localByObj.set(obj, dest);
  }
  const downloadSeconds = +((Date.now() - dlStart) / 1000).toFixed(2);

  // Extract 30s, 90s, 180s voice WAV clips
  const voiceFull = localByObj.get(manifest.voiceMasterObj)!;
  const audioClips: Record<number, string> = {};
  for (const sec of [30, 90, 180]) {
    const p = path.join(workDir, `voice-${sec}s.m4a`);
    await runCmd("ffmpeg", ["-y", "-i", voiceFull, "-t", String(sec), "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2", p]);
    audioClips[sec] = p;
  }

  const rows: BenchRow[] = [];
  const pushRow = (engine: string, segSec: number, shots: number, wallSec: number, bytes: number) => {
    const ratio = wallSec / segSec;
    rows.push({
      engine,
      segmentSeconds: segSec,
      shots,
      wallSeconds: +wallSec.toFixed(2),
      realtimeRatio: +ratio.toFixed(3),
      speedupVsFase5: +(FASE5_REAL_RATIO / Math.max(0.01, ratio)).toFixed(2),
      outputMib: +(bytes / (1024 * 1024)).toFixed(2),
      projected30mMinutes: +(ratio * 30).toFixed(1),
      projected60mMinutes: +(ratio * 60).toFixed(1),
    });
    console.log(`[bench-row] ${engine} ${segSec}s (${shots} shots): ${wallSec.toFixed(2)}s (${ratio.toFixed(2)}x RT, ${(FASE5_REAL_RATIO / ratio).toFixed(2)}x faster) → 30m≈${(ratio * 30).toFixed(1)}m`);
  };

  // --- ENGINE 1: Remotion baseline (30 s segment) ---
  {
    const segSec = 30;
    const sub = benchScenes.filter((s) => s.startSeconds < segSec).map((s) => ({
      ...s,
      endSeconds: Math.min(segSec, s.endSeconds),
    }));
    const remScenes: LongFormShotScene[] = sub.map((s) => ({
      id: s.id, startSeconds: s.startSeconds, endSeconds: s.endSeconds,
      asset: { kind: "media", mediaType: s.mediaType, url: pathToFileURL(localByObj.get(s.obj)!).href },
      motion: s.motion, provenance: s.provenance,
      direction: { camera: s.camera, eased: true, ...(s.mediaStartSeconds !== undefined ? { mediaStartSeconds: s.mediaStartSeconds } : {}), transition: { type: "dissolve", seconds: 0.3 }, look: { contrast: 1.05, saturation: 1.03, vignette: 0.16 } },
    }));
    const t0 = Date.now();
    const out = await renderLongFormDoc({
      audioUrl: pathToFileURL(audioClips[segSec]).href,
      scenes: remScenes,
      captions: manifest.captions.filter((c) => c.startSeconds < segSec).map((c) => ({ ...c, endSeconds: Math.min(segSec, c.endSeconds) })),
      narrationGaps: manifest.narrationGaps.filter((g) => g.startSeconds < segSec),
      durationSeconds: segSec,
      purpose: "approval",
      stageLocalAssets: true,
    });
    const wall = (Date.now() - t0) / 1000;
    const st = await fs.stat(out);
    pushRow("Remotion LongFormDoc (baseline)", segSec, sub.length, wall, st.size);
    await fs.rm(out, { force: true }).catch(() => {});
  }

  // --- ENGINE 2: FFmpeg Pre-Normalized Shot Concat + -c copy + single audio mux (30s, 90s, 180s) ---
  for (const segSec of [30, 90, 180]) {
    const sub = benchScenes.filter((s) => s.startSeconds < segSec).map((s) => ({ ...s, endSeconds: Math.min(segSec, s.endSeconds) }));
    const t0 = Date.now();
    const shotFiles: string[] = [];
    for (let i = 0; i < sub.length; i++) {
      const s = sub[i];
      const dur = Math.max(0.5, s.endSeconds - s.startSeconds);
      const src = localByObj.get(s.obj)!;
      const outShot = path.join(workDir, `c-shot-${segSec}-${i}.mp4`);
      if (s.mediaType === "image") {
        const frames = Math.max(15, Math.round(dur * 30));
        await runCmd("ffmpeg", [
          "-y", "-loop", "1", "-i", src,
          "-vf", `scale=2048:1152:force_original_aspect_ratio=increase,crop=2048:1152,zoompan=z='min(1.08,1+0.0005*on)':d=${frames}:s=1920x1080:fps=30,format=yuv420p`,
          "-t", dur.toFixed(3), "-an",
          "-c:v", "libx264", "-preset", "superfast", "-crf", "22", "-r", "30", "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709",
          outShot,
        ]);
      } else {
        await runCmd("ffmpeg", [
          "-y", "-stream_loop", "-1", "-ss", String(s.mediaStartSeconds ?? 0), "-i", src,
          "-vf", "scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,fps=30,format=yuv420p",
          "-t", dur.toFixed(3), "-an",
          "-c:v", "libx264", "-preset", "superfast", "-crf", "22", "-r", "30", "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709",
          outShot,
        ]);
      }
      shotFiles.push(outShot);
    }
    const listTxt = path.join(workDir, `c-list-${segSec}.txt`);
    await fs.writeFile(listTxt, shotFiles.map((f) => `file '${f}'`).join("\n"));
    const finalOut = path.join(workDir, `c-out-${segSec}.mp4`);
    await runCmd("ffmpeg", ["-y", "-f", "concat", "-safe", "0", "-i", listTxt, "-i", audioClips[segSec], "-c:v", "copy", "-c:a", "copy", "-shortest", "-movflags", "+faststart", finalOut]);
    const wall = (Date.now() - t0) / 1000;
    const st = await fs.stat(finalOut);
    pushRow("FFmpeg shot-normalize + copy (superfast)", segSec, sub.length, wall, st.size);
    await fs.rm(finalOut, { force: true }).catch(() => {});
  }

  // --- ENGINE 3: FFmpeg Hybrid filter_complex with xfade dissolves (30s, 90s, 180s) ---
  for (const segSec of [30, 90, 180]) {
    const sub = benchScenes.filter((s) => s.startSeconds < segSec).map((s) => ({ ...s, endSeconds: Math.min(segSec, s.endSeconds) }));
    const t0 = Date.now();
    const fadeSec = 0.3;
    const inputs: string[] = [];
    const prep: string[] = [];
    sub.forEach((s, i) => {
      const dur = Math.max(0.6, s.endSeconds - s.startSeconds) + (i < sub.length - 1 ? fadeSec : 0);
      const src = localByObj.get(s.obj)!;
      if (s.mediaType === "image") {
        const frames = Math.max(18, Math.round(dur * 30));
        inputs.push("-loop", "1", "-t", dur.toFixed(3), "-i", src);
        prep.push(`[${i}:v]scale=2048:1152:force_original_aspect_ratio=increase,crop=2048:1152,zoompan=z='min(1.08,1+0.0005*on)':d=${frames}:s=1920x1080:fps=30,format=yuv420p,settb=AVTB[v${i}]`);
      } else {
        inputs.push("-stream_loop", "-1", "-ss", String(s.mediaStartSeconds ?? 0), "-t", dur.toFixed(3), "-i", src);
        prep.push(`[${i}:v]scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,fps=30,format=yuv420p,settb=AVTB[v${i}]`);
      }
    });
    let prev = "v0";
    let offset = Math.max(0.3, sub[0].endSeconds - sub[0].startSeconds);
    for (let i = 1; i < sub.length; i++) {
      const outLabel = i === sub.length - 1 ? "vout" : `xf${i}`;
      prep.push(`[${prev}][v${i}]xfade=transition=fade:duration=${fadeSec}:offset=${offset.toFixed(3)}[${outLabel}]`);
      prev = outLabel;
      offset += Math.max(0.3, sub[i].endSeconds - sub[i].startSeconds);
    }
    if (sub.length === 1) prep.push(`[v0]copy[vout]`);
    const finalOut = path.join(workDir, `b-out-${segSec}.mp4`);
    await runCmd("ffmpeg", [
      "-y", ...inputs, "-i", audioClips[segSec],
      "-filter_complex", prep.join(";"),
      "-map", "[vout]", "-map", `${sub.length}:a:0`,
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "22", "-pix_fmt", "yuv420p",
      "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709",
      "-c:a", "copy", "-t", String(segSec), "-movflags", "+faststart", finalOut,
    ]);
    const wall = (Date.now() - t0) / 1000;
    const st = await fs.stat(finalOut);
    pushRow("FFmpeg hybrid xfade (veryfast)", segSec, sub.length, wall, st.size);
    await fs.rm(finalOut, { force: true }).catch(() => {});
  }

  // Build projected matrix across all commercial targets
  const best180 = rows.filter((r) => r.segmentSeconds === 180).sort((a, b) => a.realtimeRatio - b.realtimeRatio)[0];
  const bestRatio = best180?.realtimeRatio ?? 1;
  const targets = [
    { format: "Reel 30 s", targetEndToEndMin: "1–3 min", projectedRenderMin: +((bestRatio * 0.5)).toFixed(1) },
    { format: "Reel 60 s", targetEndToEndMin: "2–5 min", projectedRenderMin: +((bestRatio * 1)).toFixed(1) },
    { format: "Video 5 min", targetEndToEndMin: "5–10 min", projectedRenderMin: +((bestRatio * 5)).toFixed(1) },
    { format: "Video 10 min", targetEndToEndMin: "10–15 min", projectedRenderMin: +((bestRatio * 10)).toFixed(1) },
    { format: "Video 15 min", targetEndToEndMin: "15–20 min", projectedRenderMin: +((bestRatio * 15)).toFixed(1) },
    { format: "Documental 30 min", targetEndToEndMin: "20–35 min", projectedRenderMin: +((bestRatio * 30)).toFixed(1) },
    { format: "Documental 60 min", targetEndToEndMin: "40–60 min", projectedRenderMin: +((bestRatio * 60)).toFixed(1) },
  ];

  const report = {
    version: "fase6-render-bench-v1",
    spendUsd: 0,
    runnerInfo,
    assetDownloadSeconds: downloadSeconds,
    benchmarks: rows,
    bestEngine180s: best180,
    projectedByFormat: targets,
    gpuCostComparison: [
      { option: "GitHub Actions ubuntu-latest (4 vCPU, CPU)", costPer30mRenderUsd: 0, notes: "Gratis en repo público; ver tiempos medidos arriba." },
      { option: "FFmpeg 4-shard paralelo (4 runners CPU)", costPer30mRenderUsd: 0, notes: "Divide el tiempo medido de FFmpeg ~3.5x con concatenación -c copy." },
      { option: "Cloud GPU NVENC (Modal/RunPod L4/T4)", costPer30mRenderUsd: 0.12, notes: "Estimación conservadora (~15–20 min encendido × $0.35–0.60/h); acelera codificación x264, no composición DOM de Chromium." },
    ],
  };
  await fs.writeFile(path.join(OUT_DIR, "render-bench-report.json"), JSON.stringify(report, null, 2));
  console.log("=== FASE 6 RENDER BENCH COMPLETE ===");
  console.log(JSON.stringify({ runnerInfo, rows, targets }, null, 2));
}

main().catch((err) => {
  console.error("FASE 6 RENDER BENCH FAILED:", err);
  process.exit(1);
});
