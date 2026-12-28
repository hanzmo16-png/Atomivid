/**
 * Local pitch-preserving voice tempo adjustment via FFmpeg `atempo` (USD 0.00).
 *
 * Used for moderate duration fits (0.88 <= tempo <= 1.15) so a 30s Reel whose
 * narration lands slightly over 29.5s (or slightly short) never triggers a
 * second paid ElevenLabs TTS call ($0.1103 saved per Reel = -50% voice cost).
 */
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { VoiceResult } from "@/lib/providers/types";

export const LOCAL_TEMPO_MIN = 0.88;
export const LOCAL_TEMPO_MAX = 1.15;

export function canAdjustTempoLocally(tempo: number): boolean {
  return Number.isFinite(tempo) && tempo >= LOCAL_TEMPO_MIN && tempo <= LOCAL_TEMPO_MAX && Math.abs(tempo - 1) > 0.005;
}

function runFfmpeg(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const bin = process.env.FFMPEG_BIN || "ffmpeg";
    const proc = spawn(bin, args);
    let stderr = "";
    proc.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg atempo exited with code ${code}: ${stderr.slice(-800)}`));
    });
  });
}

export async function adjustVoiceTempoLocally(voice: VoiceResult, tempo: number): Promise<VoiceResult> {
  if (!canAdjustTempoLocally(tempo)) {
    throw new Error(`Tempo ${tempo} fuera del rango natural local [${LOCAL_TEMPO_MIN}, ${LOCAL_TEMPO_MAX}].`);
  }
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "atomivid-tempo-"));
  const ext = voice.extension || "mp3";
  const inPath = path.join(tmpDir, `in.${ext}`);
  const outPath = path.join(tmpDir, `out.${ext}`);
  try {
    await fs.writeFile(inPath, voice.audioBuffer);
    const args = [
      "-y",
      "-i", inPath,
      "-filter:a", `atempo=${tempo.toFixed(4)}`,
      "-vn",
      ...(ext === "mp3" ? ["-c:a", "libmp3lame", "-q:a", "2"] : []),
      outPath,
    ];
    await runFfmpeg(args);
    const outBuffer = await fs.readFile(outPath);
    const scaledWords = voice.words.map((w) => ({
      ...w,
      startSeconds: Math.round((w.startSeconds / tempo) * 1000) / 1000,
      endSeconds: Math.round((w.endSeconds / tempo) * 1000) / 1000,
    }));
    const newDuration = Math.round((voice.durationSeconds / tempo) * 1000) / 1000;
    return {
      ...voice,
      audioBuffer: outBuffer,
      durationSeconds: newDuration,
      words: scaledWords,
    };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
