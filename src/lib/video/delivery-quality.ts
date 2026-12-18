import { execFile } from "node:child_process";
import { promisify } from "node:util";
import ffprobe from "@ffprobe-installer/ffprobe";
import { LOUDNESS_TARGET, measureLoudness, type LoudnessMeasurement } from "./audio-master";
import { DeliverableUnverifiedError } from "./deliverable-check";
import { masterLongFormAudio } from "./long-form/mastering";

const run = promisify(execFile);
function reject(reason: string): never { throw new DeliverableUnverifiedError(reason); }

export function assertDeliveryMix(m: Pick<LoudnessMeasurement, "integratedLufs" | "truePeakDbtp">) {
  if (!Number.isFinite(m.integratedLufs) || Math.abs(m.integratedLufs - LOUDNESS_TARGET.INTEGRATED_LUFS) > 1)
    reject("audio outside integrated loudness tolerance");
  if (!Number.isFinite(m.truePeakDbtp) || m.truePeakDbtp > LOUDNESS_TARGET.TRUE_PEAK_DBTP)
    reject("audio exceeds true peak ceiling");
}

export async function checkFinalAudio(path: string) {
  assertDeliveryMix(await measureLoudness(path));
}

// Shared 48 kHz AAC, peak guard and measured output. Never publish the raw fallback.
export async function masterForDelivery(raw: string) {
  const output = raw.replace(/\.mp4$/i, ".mastered.mp4");
  if (output === raw) reject("unexpected render extension");
  try {
    const result = await masterLongFormAudio(raw, output);
    assertDeliveryMix(result.after);
    return output;
  } catch (err) {
    if (err instanceof DeliverableUnverifiedError) throw err;
    return reject("mastering or measurement failed");
  }
}

type Stream = {
  codec_type?: string; codec_name?: string; width?: number; height?: number;
  duration?: string; start_time?: string; avg_frame_rate?: string; r_frame_rate?: string;
  nb_frames?: string; sample_rate?: string;
};
function isThirty(rate?: string) {
  const [n, d] = (rate ?? "").split("/").map(Number);
  return d > 0 && Number.isFinite(n) && n / d === 30;
}

// Reel only. Avatar and Long Form have different framing and duration contracts.
export async function verifyReelMaster(path: string, seconds: number, minSeconds = 0): Promise<void> {
  if (!Number.isFinite(seconds) || seconds <= 0 || !Number.isFinite(minSeconds) || minSeconds < 0 || seconds < minSeconds) reject("invalid planned duration");
  try {
    const probe = await run(ffprobe.path, ["-v", "error", "-show_entries",
      "format=duration:stream=codec_type,codec_name,width,height,duration,start_time,avg_frame_rate,r_frame_rate,nb_frames,sample_rate",
      "-of", "json", path], { timeout: 20000, maxBuffer: 65536 });
    const info = JSON.parse(probe.stdout) as { streams: Stream[]; format: { duration: string } };
    if (Number(info.format.duration) < minSeconds) reject("shorter than narration");
    const videos = info.streams.filter(s => s.codec_type === "video");
    const tracks = info.streams.filter(s => s.codec_type === "audio");
    const v = videos[0], a = tracks[0];
    if (videos.length !== 1 || !v || v.codec_name !== "h264" || v.width !== 1080 || v.height !== 1920)
      reject("expected one vertical H.264 1080x1920 stream");
    if (tracks.length !== 1 || !a || a.codec_name !== "aac" || Number(a.sample_rate) !== 48000)
      reject("expected one AAC 48 kHz stream");
    if (!isThirty(v.avg_frame_rate) || !isThirty(v.r_frame_rate)) reject("expected 30 fps");
    if (![v, a].every(s => Math.abs(Number(s.start_time)) <= 0.08) ||
        ![info.format.duration, v.duration, a.duration].every(d => Math.abs(Number(d) - seconds) <= 0.12))
      reject("track timing mismatch");
    const frames = Number(v.nb_frames);
    if (!Number.isInteger(frames) || frames <= 0 || Math.abs(frames - seconds * 30) > 1.01)
      reject("planned frame count mismatch");
    // Decode the exact file, without frame duplication. Reject black gaps of at least two seconds.
    const decoded = await run(process.env.FFMPEG_BIN || "ffmpeg", [
      "-nostdin", "-hide_banner", "-nostats", "-v", "info", "-xerror", "-progress", "pipe:1",
      "-i", path, "-map", "0:v:0", "-map", "0:a:0", "-vsync", "0",
      "-vf", "blackdetect=d=1.95:pic_th=0.98:pix_th=0.10", "-f", "null", "-",
    ], { timeout: 180000, maxBuffer: 512 * 1024 });
    const counts = Array.from(decoded.stdout.matchAll(/^frame=\s*(\d+)/gm));
    if (!decoded.stdout.includes("progress=end") || Number(counts.at(-1)?.[1]) !== frames)
      reject("incomplete frame decode");
    if (/black_start:/.test(decoded.stderr)) reject("extended black interval");
  } catch (err) {
    if (err instanceof DeliverableUnverifiedError) throw err;
    reject("MP4 probe or full decode failed");
  }
}
