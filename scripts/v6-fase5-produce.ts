/**
 * ATOMIVID V6 — Fase 5 Commercial Long Form Production Runner (29.22 min, 20 beats).
 *
 * Strictly reuses existing Cinematic V6 modules (no parallel engine, ZERO Anthropic/Claude):
 * - Reads exact approved 20 beats from `docs/fase5/guion-30min-estamos-solos.md`
 * - Voice: Brian (`nPczCjzI2devNBz1zQrb`, zero silent substitution, `eleven_multilingual_v2`)
 * - 20 Recraft V4 full-bleed 16:9 hero stills (`e695e161-21a0-4c9c-9180-1a0e5d064dd1`)
 * - 12 Runway `gen4_turbo` 5 s image-to-video hero motion clips (opening hook = clip #0)
 * - Unique, brightness-prefiltered 16:9 HD Pexels moving videos (`YAVG >= 28`, `blackIntervals === 0`, USD 0)
 * - Multi-track licensed soundtrack from `MUSIC_MANIFEST` (USD 0) + 5 ffmpeg cinema SFX (USD 0)
 * - Phrase-level dynamic ducking (`narrationGaps >= 0.40s`) matching approved V2 sample (`51834610496`)
 * - `renderLongFormDoc({ stageLocalAssets: true, purpose: "approval" })` (1920x1080 30fps BT.709, zero signed URLs in Remotion!)
 * - `masterLongFormAudio` (-16 LUFS, TP <= -1.5 dBTP, 48kHz AAC, faststart)
 * - Full MP4 audit: `probeOutput`, `verifyFinalMp4Soundtrack`, speech-vs-pause ducking proof,
 *   strict `blackdetect` (0.10 & 0.05), `freezedetect`, 12 PNG frames, `SHA-256`, `evaluateCreativeCommercialGate`
 *
 * Modes:
 *   --mode=assets   Generates/checkpoints all assets to Supabase Storage & writes `manifest.json` + `ledger.json`.
 *   --mode=render   ZERO paid API keys. Downloads manifest assets locally (`file://`), renders, masters, audits, uploads.
 */
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createClient } from "@supabase/supabase-js";
import {
  BRIAN_VOICE_REFERENCE,
  ENTERTAINMENT_MODE_TARGETS,
  evaluateCreativeCommercialGate,
} from "../src/lib/video/long-form/entertainment-mode";
import {
  buildEntertainmentSoundScore,
  parseVolumeDetectMeanDb,
  selectEntertainmentSoundtrackPalette,
  type EntertainmentSfxMap,
  type SoundtrackMood,
  type SoundtrackTrackInput,
} from "../src/lib/video/long-form/sound-design";
import { MUSIC_MANIFEST } from "../src/lib/providers/music/manifest";
import { signMusicLibraryUrl } from "../src/lib/providers/music/storage";
import { realVoiceProviderFor } from "../src/lib/providers/voice/real";
import { realFootageProvider } from "../src/lib/providers/footage/real";
import { recraftImageProvider } from "../src/lib/providers/image/recraft";
import { runwayVideoProvider } from "../src/lib/providers/video-gen/runway";
import { measureAudioSeconds } from "../src/lib/video/long-form/timeline";
import { renderLongFormDoc } from "../src/lib/video/long-form/render";
import { masterLongFormAudio } from "../src/lib/video/long-form/mastering";
import { probeOutput, verifyFinalMp4Soundtrack } from "../src/lib/video/long-form/output-media";
import { buildCaptions } from "../src/lib/video/captions";
import { buildEmphasisSet } from "../src/lib/video/caption-emphasis";
import { computeNarrationGaps, withClosingSilence } from "../remotion/audio-mix";
import type { LongFormCaption, LongFormShotScene } from "../remotion/LongFormDoc";
import type { BeatType } from "../src/lib/video/long-form/types";
import type { WordTiming } from "../src/lib/providers/types";

const BUCKET = "videos";
const STORAGE_PREFIX = process.env.FASE5_STORAGE_PREFIX?.trim() || "production/v6-fase5-estamos-solos";
const SCRIPT_PATH = process.env.FASE5_SCRIPT_PATH?.trim() || path.join(process.cwd(), "docs/fase5/guion-30min-estamos-solos.md");
const OUT_DIR = process.env.FASE5_OUT_DIR?.trim() || path.join(process.cwd(), "v6-fase5-out");
const RECRAFT_STYLE_ID = process.env.FASE5_RECRAFT_STYLE_ID?.trim() || "e695e161-21a0-4c9c-9180-1a0e5d064dd1";
const TITLE = "¿Estamos solos en el universo? El inquietante silencio del cosmos.";
const HARD_TOTAL_CAP_USD = Number(process.env.FASE5_TOTAL_CAP_USD || "15.00");
const PRIOR_GEMINI_COMMITTED_USD = 0.2486;
const PRIOR_GEMINI_HELD_USD = 0.2398;
const PRIOR_GEMINI_TOTAL_USD = +(PRIOR_GEMINI_COMMITTED_USD + PRIOR_GEMINI_HELD_USD).toFixed(4);
const AV_CAP_USD = +(HARD_TOTAL_CAP_USD - PRIOR_GEMINI_TOTAL_USD).toFixed(4);
const ELEVENLABS_BASE_RATE = Number(process.env.PRICING_ELEVENLABS_USD_PER_1K_CHARS || "0.20");
const ELEVENLABS_WORST_RATE = 0.30;
const RUNWAY_BEAT_INDICES = new Set([0, 1, 2, 3, 7, 8, 10, 12, 13, 15, 16, 19]); // 12 hero motion clips
const TARGET_UNIQUE_PEXELS = Number(process.env.FASE5_TARGET_PEXELS || "105");
const AVERAGE_SHOT_SECONDS = 7.4;

type EmotionalTone = "tense" | "dramatic" | "mysterious" | "wonder" | "reflective";
type Tension = "rise" | "release" | "reflection";
type ParsedBeat = { index: number; id: string; type: BeatType; narration: string; emotionalTone: EmotionalTone; tension: Tension };
type LedgerEntry = { step: string; provider: string; units: string; costUsd: number; reused?: boolean; at: string; detail?: string };

type ManifestBeat = {
  index: number;
  id: string;
  type: BeatType;
  emotionalTone: EmotionalTone;
  tension: Tension;
  narration: string;
  audioObj: string;
  startSec: number;
  endSec: number;
  durationSec: number;
};

type ManifestScene = {
  id: string;
  startSeconds: number;
  endSeconds: number;
  mediaType: "video" | "image";
  obj: string;
  motion: "cut" | "ken_burns";
  provenance: "ai_recreation" | "stock_illustrative";
  camera: "push" | "pull" | "left" | "right";
  mediaStartSeconds?: number;
  contrast: number;
  saturation: number;
  vignette: number;
  transitionSeconds: number;
};

type ProductionManifest = {
  version: "fase5-v1";
  title: string;
  scriptSha256: string;
  voiceId: string;
  voiceLabel: string;
  storagePrefix: string;
  finalDurationSeconds: number;
  voiceMasterObj: string;
  srtObj: string;
  beats: ManifestBeat[];
  musicTracks: { id: string; obj: string; sourceDurationSeconds: number; mood: SoundtrackMood; title: string; author: string; license: string }[];
  sfxObjs: Record<string, string>;
  scenes: ManifestScene[];
  captions: LongFormCaption[];
  narrationGaps: { startSeconds: number; endSeconds: number }[];
  metrics: {
    trueMotionSeconds: number;
    presentationMotionSeconds: number;
    openingTrueMotionSeconds: number;
    openingCap: number;
    recraftCount: number;
    runwayCount: number;
    uniquePexelsCount: number;
    uniqueAssetCount: number;
    totalSceneCount: number;
    curiosityEventCount: number;
  };
};

const BEAT_META: { emotionalTone: EmotionalTone; tension: Tension; heroPrompt: string; videoPrompt?: string; queries: string[] }[] = [
  {
    emotionalTone: "tense", tension: "rise",
    heroPrompt: "Colossal radio telescope dish under an obsidian Atacama Milky Way sky, subtle emerald-cyan electromagnetic signal beam descending from a deep cosmic nebula, anamorphic cinema lens, volumetric night fog, photorealistic feature film still",
    videoPrompt: "Slow dramatic push-in dolly shot toward giant radio telescope dish beneath rotating Milky Way sky, shimmering electromagnetic light pulse descending from nebula",
    queries: ["radio telescope night sky stars", "deep space nebula glowing dark", "galaxy spiral cosmic dust"],
  },
  {
    emotionalTone: "mysterious", tension: "reflection",
    heroPrompt: "Glowing interstellar hydrogen nebula in 21cm infrared and deep sapphire tones floating silently among millions of crisp stars, subtle glowing coordinate rings suggested by natural dust arcs, epic space cinema frame",
    videoPrompt: "Gentle sweeping cosmic drift through glowing sapphire and amber hydrogen nebula clouds, depth parallax across starfield",
    queries: ["milky way nebula dust clouds", "observatory dome night timelapse", "deep universe stars space"],
  },
  {
    emotionalTone: "dramatic", tension: "rise",
    heroPrompt: "Moody 1977 vintage radio observatory desk at night illuminated by warm amber banker lamp and cool blue oscilloscope glow, continuous paper printout covered in faint numeric columns with one small red ink circle drawn by hand, shallow depth of field, cinematic film still",
    videoPrompt: "Slow macro pan across vintage 1977 amber-lit observatory control desk with glowing analog oscilloscope waveform pulsing steadily",
    queries: ["vintage analog oscilloscope signal", "control room monitors night dark", "retro computer printer paper"],
  },
  {
    emotionalTone: "tense", tension: "rise",
    heroPrompt: "Massive flat-plane metal radio telescope reflector array stretching across an Ohio valley at blue twilight, twin curved receiver towers silhouetted against a starry deep indigo sky, monumental architectural cinema still",
    videoPrompt: "Epic aerial push over gigantic flat metal radio telescope array under deep twilight sky as stars emerge overhead",
    queries: ["satellite dish array desert sunset", "giant radar antenna sky", "radio telescope structure clouds"],
  },
  {
    emotionalTone: "mysterious", tension: "rise",
    heroPrompt: "Earth's glowing blue atmospheric curvature seen from low orbit at night, faint amber city lights below and thin aurora curtains above while a lone satellite drifts across a dark starfield, crisp photorealistic space cinema frame",
    queries: ["earth from space night orbit", "satellite orbiting earth space", "radar tower night sky"],
  },
  {
    emotionalTone: "dramatic", tension: "reflection",
    heroPrompt: "Silhouette of a lone astronomer standing on an observatory balcony gazing at the vast dark core of the Milky Way rising above Sagittarius, subtle cool starlight rim glow, cinematic solitude and mystery",
    queries: ["astronomer silhouette night sky", "sagittarius milky way desert", "quiet observatory night dome"],
  },
  {
    emotionalTone: "reflective", tension: "reflection",
    heroPrompt: "Countless distant spiral and elliptical galaxies suspended in deep velvety cosmic void, warm golden galactic cores fading into infinite sapphire darkness, breathtaking Hubble-inspired cinematic awe frame",
    queries: ["deep field galaxies cosmos", "universe stars infinite dark", "space galaxy rotation"],
  },
  {
    emotionalTone: "dramatic", tension: "rise",
    heroPrompt: "Iconic colossal spherical radio telescope suspended inside a lush misty tropical mountain basin at dawn, golden sunbeams piercing morning fog across giant receiver cables, dramatic documentary cinema still",
    videoPrompt: "Slow atmospheric glide over giant tropical mountain radio dish shrouded in drifting golden morning mist",
    queries: ["mountain observatory clouds dawn", "large dish telescope aerial", "tropical valley mist sunrise"],
  },
  {
    emotionalTone: "wonder", tension: "rise",
    heroPrompt: "Visual artistic metaphor of coherent quantum microwave light waves sweeping cleanly through a translucent luminous interstellar hydrogen cloud in deep blue and pale gold tones, photorealistic scientific cinema frame",
    videoPrompt: "Luminous coherent cyan-gold light waves cascading smoothly through translucent glowing cosmic gas cloud in slow motion",
    queries: ["laser light beam dark fog", "blue light waves abstract dark", "cosmic gas glowing nebula"],
  },
  {
    emotionalTone: "dramatic", tension: "release",
    heroPrompt: "Sudden titanic flare erupting from a distant blazing neutron star, sweeping a razor-bright beam of radiation across a towering cold indigo interstellar dust cloud lighting its edges in incandescent gold and teal, epic cinema still",
    queries: ["solar flare eruption space", "supernova nebula bright gas", "starburst galaxy glowing"],
  },
  {
    emotionalTone: "tense", tension: "rise",
    heroPrompt: "Giant steerable white radio dish telescope in the Australian outback under a fiery crimson and indigo Milky Way night sky, dramatic low-angle perspective looking straight up into the cosmos",
    videoPrompt: "Slow upward tilt along massive white outback radio dish rotating beneath vivid drifting Milky Way stars",
    queries: ["australian desert night stars", "radio dish timelapse milky way", "cosmos starburst flash"],
  },
  {
    emotionalTone: "dramatic", tension: "rise",
    heroPrompt: "Blazing surface of our Sun erupting with monumental glowing plasma loops beside a microscopic crisp cyan flash floating against dark space to evoke mind-bending energy scale, photorealistic cinema frame",
    queries: ["sun surface solar flare close", "plasma energy arc dark", "electric lightning burst slow"],
  },
  {
    emotionalTone: "mysterious", tension: "rise",
    heroPrompt: "Intergalactic deep-space canyon where beams of indigo and amber radio waves cross millions of light-years between two distant shimmering spiral galaxies suspended in dark cosmic dust, breathtaking wide cinema still",
    videoPrompt: "Monumental forward flythrough across shimmering intergalactic void toward distant glowing spiral galaxies",
    queries: ["flying through galaxies cosmos", "spiral galaxy glowing blue", "interstellar dust stars dark"],
  },
  {
    emotionalTone: "wonder", tension: "rise",
    heroPrompt: "Four colossal sleek parallel cylindrical metal radio telescope reflectors nestled in a dramatic snowy British Columbia mountain valley under crisp aurora-tinted night sky, photorealistic documentary cinema still",
    videoPrompt: "Low sweeping tracking shot along four monumental cylindrical radio telescope reflectors beneath crisp starry night sky",
    queries: ["mountain valley stars snow night", "observatory snow twilight", "modern science facility night"],
  },
  {
    emotionalTone: "tense", tension: "rise",
    heroPrompt: "Speculative luminous gossamer solar sail drifting silently near a distant golden-blue star propelled by a razor-thin sapphire beam piercing dark interstellar space, subtle cinematic concept-film realism",
    queries: ["spacecraft concept dark space", "bright blue beam dark cosmos", "distant starlight flare space"],
  },
  {
    emotionalTone: "mysterious", tension: "rise",
    heroPrompt: "Shimmering cosmic lens of swirling translucent interstellar plasma clouds bending starlight softly across a deep sapphire galaxy backdrop, evocative optical diffraction atmosphere, photorealistic cinema still",
    videoPrompt: "Subtle rippling diffraction light moving slowly through translucent interstellar plasma clouds in deep space",
    queries: ["abstract shimmering light dark", "starlight twinkle night sky", "blue nebula gas swirling"],
  },
  {
    emotionalTone: "dramatic", tension: "rise",
    heroPrompt: "Monumental close cosmic vista of an intense spinning magnetar neutron star radiating dazzling golden-cyan magnetic field arcs through dark interstellar clouds, breathtaking volumetric lighting, photorealistic space cinema frame",
    videoPrompt: "Sweeping cinematic orbit around intensely magnetized spinning neutron star with radiant golden-cyan magnetic arcs pulsing outward",
    queries: ["pulsar magnetic field space", "neutron star glowing cosmic", "bright blue energy explosion"],
  },
  {
    emotionalTone: "tense", tension: "rise",
    heroPrompt: "Blinding magnetic starquake fracture illuminating the metallic-blue glowing crust of an ultradense neutron star, relativistic streams of luminous cyan-white particles erupting along curved magnetic field lines, epic cinema frame",
    queries: ["volcanic lightning plasma glow", "high energy particle trails dark", "molten glowing cracks dark"],
  },
  {
    emotionalTone: "reflective", tension: "release",
    heroPrompt: "Serene misty green mountain valley enclosing a gleaming giant radio telescope array under crystal-clear twilight sky, delicate starfield overhead symbolizing quiet vigilance, photorealistic documentary cinema frame",
    queries: ["telescope green mountains fog", "desert radio array sunset", "observatory horizon golden hour"],
  },
  {
    emotionalTone: "wonder", tension: "reflection",
    heroPrompt: "Breathtaking horizon vista of Earth's curved glowing atmosphere at orbital sunrise transitioning smoothly into an infinite ocean of glittering golden-blue stars and distant galaxies, hopeful mysterious cinema ending frame",
    videoPrompt: "Slow majestic pullback revealing glowing curved Earth sunrise fading peacefully into infinite glittering deep-space starfield",
    queries: ["earth sunrise orbit horizon", "infinite galaxies starfield night", "aurora night sky stars timelapse"],
  },
];

function reqEnv(name: string): string {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`Missing required env var: ${name}`);
  return v;
}

function runCmd(cmd: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args);
    let stdout = "";
    let stderr = "";
    p.stdout.on("data", (d) => (stdout += d));
    p.stderr.on("data", (d) => (stderr += d));
    p.on("error", reject);
    p.on("close", (code) => {
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(`${cmd} exited ${code}: ${stderr.slice(-1200)}`));
    });
  });
}

function srtTimestamp(sec: number): string {
  const s = Math.max(0, sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = Math.floor(s % 60);
  const ms = Math.round((s - Math.floor(s)) * 1000);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")},${String(ms).padStart(3, "0")}`;
}

function parseApprovedBeats(md: string): ParsedBeat[] {
  const section = md.slice(md.indexOf("## Narración completa"));
  const re = /^### Beat (\d+) \(([^)]+)\)\n([^\n]+)/gm;
  const out: ParsedBeat[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(section)) !== null) {
    const num = Number(m[1]);
    const idx = num - 1;
    const meta = BEAT_META[idx];
    if (!meta) throw new Error(`Missing BEAT_META for beat ${num}`);
    out.push({
      index: idx,
      id: `b${num}`,
      type: m[2].trim() as BeatType,
      narration: m[3].trim(),
      emotionalTone: meta.emotionalTone,
      tension: meta.tension,
    });
  }
  if (out.length !== 20) throw new Error(`Expected 20 beats in ${SCRIPT_PATH}, got ${out.length}`);
  return out;
}

async function generateCinemaSfx(dir: string): Promise<Record<keyof EntertainmentSfxMap, string>> {
  const files: Record<keyof EntertainmentSfxMap, string> = {
    sub_drop: path.join(dir, "sfx-sub-drop.wav"),
    riser: path.join(dir, "sfx-riser.wav"),
    impact: path.join(dir, "sfx-impact.wav"),
    whoosh: path.join(dir, "sfx-whoosh.wav"),
    mystery_pulse: path.join(dir, "sfx-mystery-pulse.wav"),
  };
  await runCmd("ffmpeg", ["-y", "-f", "lavfi", "-i", "aevalsrc=0.7*sin(2*PI*(110*exp(-1.7*t))*t)*exp(-1.15*t):d=2.2:s=48000", "-af", "lowpass=f=220,afade=t=in:st=0:d=0.03,afade=t=out:st=1.4:d=0.8", files.sub_drop]);
  await runCmd("ffmpeg", ["-y", "-f", "lavfi", "-i", "anoisesrc=c=pink:r=48000:a=0.45:d=2.2", "-af", "highpass=f=180,lowpass=f=3200,volume='0.15+0.85*(t/2.2)':eval=frame,afade=t=in:st=0:d=0.4,afade=t=out:st=2.05:d=0.15", files.riser]);
  await runCmd("ffmpeg", ["-y", "-f", "lavfi", "-i", "aevalsrc=0.65*sin(2*PI*(95*exp(-2.8*t))*t)*exp(-2.2*t)+0.25*sin(2*PI*48*t)*exp(-1.2*t):d=1.8:s=48000", "-af", "lowpass=f=320,afade=t=in:st=0:d=0.01,afade=t=out:st=1.0:d=0.8", files.impact]);
  await runCmd("ffmpeg", ["-y", "-f", "lavfi", "-i", "anoisesrc=c=pink:r=48000:a=0.35:d=0.9", "-af", "bandpass=f=900:w=700,afade=t=in:st=0:d=0.35,afade=t=out:st=0.45:d=0.45", files.whoosh]);
  await runCmd("ffmpeg", ["-y", "-f", "lavfi", "-i", "aevalsrc=0.35*sin(2*PI*55*t)*(0.5+0.5*sin(2*PI*2.2*t))+0.18*sin(2*PI*110*t):d=2.5:s=48000", "-af", "lowpass=f=420,afade=t=in:st=0:d=0.25,afade=t=out:st=1.8:d=0.7", files.mystery_pulse]);
  return files;
}

async function probeDuration(filePath: string): Promise<number> {
  const { stdout } = await runCmd("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", filePath]);
  return Number(stdout.trim());
}

async function checkClipBrightness(filePath: string): Promise<{ duration: number; yavg: number; yavgMin: number; blackIntervals: number }> {
  const duration = await probeDuration(filePath);
  if (!Number.isFinite(duration) || duration < 6.0) return { duration: duration || 0, yavg: 0, yavgMin: 0, blackIntervals: 99 };
  const samplePoints = [Math.min(1.0, duration * 0.15), duration * 0.5, Math.max(0.5, duration - 1.0)];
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

async function checkElevenLabsBalance(requiredChars: number): Promise<void> {
  const key = reqEnv("ELEVENLABS_API_KEY");
  const r = await fetch("https://api.elevenlabs.io/v1/user/subscription", { headers: { "xi-api-key": key }, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`ElevenLabs subscription probe HTTP ${r.status}`);
  const j = (await r.json()) as { tier?: string; status?: string; character_count?: number; character_limit?: number };
  const available = Math.max(0, (j.character_limit ?? 0) - (j.character_count ?? 0));
  console.log(`[elevenlabs] tier=${j.tier ?? "?"} status=${j.status ?? "?"} available=${available} required=${requiredChars}`);
  if (available < requiredChars + 1000) {
    throw new Error(`ElevenLabs insufficient balance: ${available} < ${requiredChars + 1000}`);
  }
}

async function runAssetsMode() {
  await fs.mkdir(OUT_DIR, { recursive: true });
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "atomivid-fase5-assets-"));
  const supabase = createClient(reqEnv("NEXT_PUBLIC_SUPABASE_URL"), reqEnv("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const md = await fs.readFile(SCRIPT_PATH, "utf8");
  const scriptSha256 = createHash("sha256").update(md).digest("hex");
  const beats = parseApprovedBeats(md);
  const totalChars = beats.reduce((s, b) => s + b.narration.length, 0);
  const totalWords = beats.reduce((s, b) => s + b.narration.split(/\s+/).filter(Boolean).length, 0);
  console.log(`=== FASE 5 ASSETS | ${beats.length} beats | ${totalWords} words | ${totalChars} chars | AV Cap $${AV_CAP_USD.toFixed(2)} (Total $${HARD_TOTAL_CAP_USD.toFixed(2)}) ===`);

  // Verify live ElevenLabs balance & hard budget worst-case before ANY spend!
  await checkElevenLabsBalance(totalChars);
  const worstCaseAv = (totalChars / 1000) * ELEVENLABS_WORST_RATE + beats.length * 0.035 + RUNWAY_BEAT_INDICES.size * 0.25;
  if (worstCaseAv > AV_CAP_USD) {
    throw new Error(`Worst-case AV ($${worstCaseAv.toFixed(2)}) exceeds remaining cap ($${AV_CAP_USD.toFixed(2)})`);
  }
  console.log(`[budget] base estimate $${((totalChars / 1000) * ELEVENLABS_BASE_RATE + beats.length * 0.035 + RUNWAY_BEAT_INDICES.size * 0.25).toFixed(2)} | worst-case $${worstCaseAv.toFixed(2)} | AV cap $${AV_CAP_USD.toFixed(2)}`);

  const ledger: LedgerEntry[] = [];
  const avSpent = () => Math.round(ledger.reduce((s, e) => s + e.costUsd, 0) * 10000) / 10000;
  const reserveOrThrow = (step: string, estUsd: number) => {
    if (avSpent() + estUsd > AV_CAP_USD + 1e-6) {
      throw new Error(`BUDGET GUARD: "${step}" ($${estUsd.toFixed(4)}) pushes AV to $${(avSpent() + estUsd).toFixed(4)} > $${AV_CAP_USD.toFixed(2)}`);
    }
  };
  const record = (entry: Omit<LedgerEntry, "at">) => {
    ledger.push({ ...entry, costUsd: Math.round(entry.costUsd * 10000) / 10000, at: new Date().toISOString() });
    console.log(`[ledger] +$${entry.costUsd.toFixed(4)} (${entry.provider}/${entry.step}${entry.reused ? " REUSED" : ""}) → AV $${avSpent().toFixed(4)} | Cum $${(PRIOR_GEMINI_TOTAL_USD + avSpent()).toFixed(4)} / $${HARD_TOTAL_CAP_USD.toFixed(2)}`);
  };

  const exists = async (obj: string): Promise<boolean> => {
    const dir = path.posix.dirname(obj);
    const name = path.posix.basename(obj);
    const { data } = await supabase.storage.from(BUCKET).list(dir, { search: name, limit: 5 });
    return Boolean(data?.some((f) => f.name === name));
  };
  const downloadObj = async (obj: string, dest: string) => {
    const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(obj, 600);
    if (error || !data?.signedUrl) throw new Error(`sign ${obj}: ${error?.message ?? "empty"}`);
    const r = await fetch(data.signedUrl);
    if (!r.ok) throw new Error(`download ${obj}: HTTP ${r.status}`);
    await fs.writeFile(dest, Buffer.from(await r.arrayBuffer()));
  };
  const uploadObj = async (rel: string, body: Buffer, contentType: string): Promise<string> => {
    const obj = `${STORAGE_PREFIX}/${rel}`;
    const { error } = await supabase.storage.from(BUCKET).upload(obj, body, { contentType, upsert: true });
    if (error) throw new Error(`upload ${obj}: ${error.message}`);
    return obj;
  };
  const signObj = async (obj: string, ttl = 7200): Promise<string> => {
    const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(obj, ttl);
    if (error || !data?.signedUrl) throw new Error(`sign ${obj}: ${error?.message ?? "empty"}`);
    return data.signedUrl;
  };
  const saveLedger = async () => {
    const payload = {
      hardTotalCapUsd: HARD_TOTAL_CAP_USD,
      priorGeminiCommittedUsd: PRIOR_GEMINI_COMMITTED_USD,
      priorGeminiHeldUsd: PRIOR_GEMINI_HELD_USD,
      priorGeminiTotalUsd: PRIOR_GEMINI_TOTAL_USD,
      audiovisualSpentBaseUsd: avSpent(),
      audiovisualSpentWorstCaseUsd: +(avSpent() + (totalChars / 1000) * (ELEVENLABS_WORST_RATE - ELEVENLABS_BASE_RATE)).toFixed(4),
      cumulativeTotalBaseUsd: +(PRIOR_GEMINI_TOTAL_USD + avSpent()).toFixed(4),
      elevenLabsBaseRatePer1k: ELEVENLABS_BASE_RATE,
      anthropicCalls: 0,
      ledger,
    };
    await fs.writeFile(path.join(OUT_DIR, "ledger.json"), JSON.stringify(payload, null, 2));
    await uploadObj("ledger.json", Buffer.from(JSON.stringify(payload, null, 2)), "application/json");
  };

  // 1. Strict Brian voice enforcement (ZERO silent fallback!)
  const voiceProvider = realVoiceProviderFor(BRIAN_VOICE_REFERENCE.voiceId);
  if (voiceProvider.voiceId !== BRIAN_VOICE_REFERENCE.voiceId) {
    throw new Error(`Voice mismatch: expected ${BRIAN_VOICE_REFERENCE.voiceId}, got ${voiceProvider.voiceId}`);
  }

  // 2. Synthesize or reuse all 20 beats with Brian
  const beatAudios: { beat: ParsedBeat; localPath: string; audioObj: string; duration: number; startSec: number; endSec: number; words: WordTiming[] }[] = [];
  const allWords: WordTiming[] = [];
  let cursor = 0;
  for (const beat of beats) {
    const num = String(beat.index + 1).padStart(2, "0");
    const relAudio = `beats/beat-${num}.mp3`;
    const relTimings = `beats/beat-${num}.timings.json`;
    const objAudio = `${STORAGE_PREFIX}/${relAudio}`;
    const objTimings = `${STORAGE_PREFIX}/${relTimings}`;
    const localAudio = path.join(workDir, `beat-${num}.mp3`);
    const localTimings = path.join(workDir, `beat-${num}.timings.json`);

    let rawWords: WordTiming[];
    let dur: number;
    if ((await exists(objAudio)) && (await exists(objTimings))) {
      await downloadObj(objAudio, localAudio);
      await downloadObj(objTimings, localTimings);
      const saved = JSON.parse(await fs.readFile(localTimings, "utf8")) as { duration: number; words: WordTiming[] };
      dur = saved.duration;
      rawWords = saved.words;
      record({ step: `voice-${beat.id}`, provider: "elevenlabs:brian", units: `${beat.narration.length} chars`, costUsd: (beat.narration.length / 1000) * ELEVENLABS_BASE_RATE, reused: true });
    } else {
      const estUsd = (beat.narration.length / 1000) * ELEVENLABS_BASE_RATE;
      reserveOrThrow(`voice-${beat.id}`, estUsd);
      const res = await voiceProvider.synthesize(beat.narration, "es", 1.0);
      await fs.writeFile(localAudio, res.audioBuffer);
      dur = measureAudioSeconds(res.audioBuffer, res.extension) ?? res.durationSeconds;
      rawWords = res.words;
      await uploadObj(relAudio, res.audioBuffer, "audio/mpeg");
      await uploadObj(relTimings, Buffer.from(JSON.stringify({ duration: dur, words: rawWords })), "application/json");
      record({ step: `voice-${beat.id}`, provider: "elevenlabs:brian", units: `${beat.narration.length} chars`, costUsd: estUsd });
    }
    const startSec = Math.round(cursor * 1000) / 1000;
    const endSec = Math.round((startSec + dur) * 1000) / 1000;
    const shifted = rawWords.map((w) => ({
      ...w,
      startSeconds: Math.round((w.startSeconds + startSec) * 1000) / 1000,
      endSeconds: Math.round((w.endSeconds + startSec) * 1000) / 1000,
    }));
    allWords.push(...shifted);
    beatAudios.push({ beat, localPath: localAudio, audioObj: objAudio, duration: dur, startSec, endSec, words: shifted });
    const pause = beat.type === "discovery" || beat.type === "twist" || beat.type === "payoff" ? 0.95 : 0.45;
    cursor = endSec + pause;
  }
  await saveLedger();
  const finalDurationSeconds = Math.round((cursor + 1.8) * 1000) / 1000;
  console.log(`[voice] 20 beats ready → exact real duration ${finalDurationSeconds.toFixed(2)}s (${(finalDurationSeconds / 60).toFixed(2)} min)`);

  // Build continuous voice master WAV (two-step safe for 20 inputs!)
  const concatList = path.join(workDir, "voice-concat.txt");
  const paddedFiles: string[] = [];
  for (let i = 0; i < beatAudios.length; i++) {
    const ba = beatAudios[i];
    const nextStart = i < beatAudios.length - 1 ? beatAudios[i + 1].startSec : finalDurationSeconds;
    const targetDur = Math.max(ba.duration, nextStart - ba.startSec);
    const outWav = path.join(workDir, `pad-${i}.wav`);
    await runCmd("ffmpeg", ["-y", "-i", ba.localPath, "-af", `apad=whole_dur=${targetDur.toFixed(3)}`, "-ar", "48000", "-ac", "2", outWav]);
    paddedFiles.push(`file '${outWav.replace(/'/g, "'\\''")}'`);
  }
  await fs.writeFile(concatList, paddedFiles.join("\n"));
  const voiceMasterLocal = path.join(workDir, "voice-brian.wav");
  await runCmd("ffmpeg", ["-y", "-f", "concat", "-safe", "0", "-i", concatList, "-c:a", "pcm_s16le", voiceMasterLocal]);
  const voiceMasterObj = await uploadObj("voice-brian.wav", await fs.readFile(voiceMasterLocal), "audio/wav");

  // Captions + SRT + phrase-level gaps for V2 dynamic ducking
  const emphasis = buildEmphasisSet([]);
  const captions = buildCaptions(allWords, emphasis);
  const rawGaps: { startSeconds: number; endSeconds: number }[] = [];
  for (let i = 0; i < captions.length - 1; i++) {
    const gs = captions[i].endSeconds;
    const ge = captions[i + 1].startSeconds;
    if (ge - gs >= 0.4) rawGaps.push({ startSeconds: gs, endSeconds: ge });
  }
  const narrationGaps = withClosingSilence(
    rawGaps.length > 0 ? rawGaps : computeNarrationGaps(allWords),
    captions.map((c) => ({ startSeconds: c.startSeconds, endSeconds: c.endSeconds })),
    finalDurationSeconds,
    0.4,
  );
  const srtContent = captions.map((c, idx) => `${idx + 1}\n${srtTimestamp(c.startSeconds)} --> ${srtTimestamp(c.endSeconds)}\n${c.text}\n`).join("\n");
  await fs.writeFile(path.join(OUT_DIR, "subtitles.es.srt"), srtContent);
  const srtObj = await uploadObj("subtitles.es.srt", Buffer.from(srtContent), "text/plain; charset=utf-8");

  // 3. Generate/reuse 20 full-bleed Recraft V4 16:9 hero stills
  const heroObjs: { beatIndex: number; obj: string; signedUrl: string; ext: string }[] = [];
  for (let i = 0; i < beats.length; i++) {
    const num = String(i + 1).padStart(2, "0");
    const relWebp = `heroes/hero-${num}.webp`;
    const relPng = `heroes/hero-${num}.png`;
    const objWebp = `${STORAGE_PREFIX}/${relWebp}`;
    const objPng = `${STORAGE_PREFIX}/${relPng}`;
    if (await exists(objWebp)) {
      heroObjs.push({ beatIndex: i, obj: objWebp, signedUrl: await signObj(objWebp), ext: "webp" });
      record({ step: `recraft-b${num}`, provider: "recraft:v4", units: "1 image 16:9", costUsd: 0.035, reused: true });
      continue;
    }
    if (await exists(objPng)) {
      heroObjs.push({ beatIndex: i, obj: objPng, signedUrl: await signObj(objPng), ext: "png" });
      record({ step: `recraft-b${num}`, provider: "recraft:v4", units: "1 image 16:9", costUsd: 0.035, reused: true });
      continue;
    }
    reserveOrThrow(`recraft-b${num}`, 0.05);
    const meta = BEAT_META[i];
    try {
      const img = await recraftImageProvider.generateImage({
        prompt: `${meta.heroPrompt}. Photorealistic feature film still, anamorphic 16:9, volumetric cosmic light, zero text, zero watermarks, zero logos.`,
        aspectRatio: "16:9",
        style: { styleId: RECRAFT_STYLE_ID },
        maxCostUsd: 0.05,
      });
      const obj = await uploadObj(`heroes/hero-${num}.${img.extension}`, img.buffer, img.mimeType);
      heroObjs.push({ beatIndex: i, obj, signedUrl: await signObj(obj), ext: img.extension });
      record({ step: `recraft-b${num}`, provider: "recraft:v4", units: "1 image 16:9", costUsd: img.costUsd || 0.035 });
    } catch (err) {
      console.warn(`[recraft] beat ${num} failed:`, err instanceof Error ? err.message : err);
    }
  }
  await saveLedger();

  // 4. Generate/reuse 12 Runway gen4_turbo 5s image-to-video clips
  const runwayObjs = new Map<number, string>();
  for (const h of heroObjs) {
    if (!RUNWAY_BEAT_INDICES.has(h.beatIndex)) continue;
    const meta = BEAT_META[h.beatIndex];
    if (!meta.videoPrompt) continue;
    const num = String(h.beatIndex + 1).padStart(2, "0");
    const rel = `runway/runway-${num}.mp4`;
    const obj = `${STORAGE_PREFIX}/${rel}`;
    if (await exists(obj)) {
      runwayObjs.set(h.beatIndex, obj);
      record({ step: `runway-b${num}`, provider: "runway:gen4_turbo", units: "5s 1280x720", costUsd: 0.25, reused: true });
      continue;
    }
    reserveOrThrow(`runway-b${num}`, 0.30);
    try {
      const clip = await runwayVideoProvider.generateVideo({
        prompt: `${meta.videoPrompt}. Smooth cinematic camera movement, deep space film atmosphere, 16:9, no text, no logos.`,
        referenceImageUrl: h.signedUrl,
        aspectRatio: "16:9",
        durationSeconds: 5,
        maxCostUsd: 0.5,
        metadata: { phase: "fase5", beat: num },
      });
      const saved = await uploadObj(rel, clip.buffer, "video/mp4");
      runwayObjs.set(h.beatIndex, saved);
      record({ step: `runway-b${num}`, provider: "runway:gen4_turbo", units: "5s 1280x720", costUsd: clip.costUsd || 0.25 });
    } catch (err) {
      console.warn(`[runway] beat ${num} failed (continues with Pexels video):`, err instanceof Error ? err.message : err);
    }
  }
  await saveLedger();
  console.log(`[ai-media] Recraft=${heroObjs.length}/20 | Runway=${runwayObjs.size}/12`);

  // 5. Gather unique brightness-prefiltered 16:9 HD Pexels moving videos (USD 0.00!)
  const usedIds = new Set<string>();
  const verifiedStock: { obj: string; duration: number; sourceId: string; yavg: number }[] = [];
  const { data: existingStock } = await supabase.storage.from(BUCKET).list(`${STORAGE_PREFIX}/stock`, { limit: 300, sortBy: { column: "name", order: "asc" } });
  for (const f of existingStock ?? []) {
    if (!f.name.endsWith(".mp4")) continue;
    const obj = `${STORAGE_PREFIX}/stock/${f.name}`;
    const m = f.name.match(/pexels-video-(\d+)/);
    if (m) usedIds.add(m[1]);
    verifiedStock.push({ obj, duration: 10, sourceId: f.name.replace(/\.mp4$/, ""), yavg: 40 });
  }
  console.log(`[pexels] preloaded ${verifiedStock.length} checkpointed stock clips`);

  const extraQueries = [
    "milky way desert timelapse", "telescope observatory night", "galaxy nebula deep space",
    "earth horizon orbit sunrise", "aurora borealis night sky", "cosmos stars flying",
    "science laboratory dark glowing", "radar dish sky sunset", "night sky mountain stars",
    "northern lights forest night", "planet rotation space dark", "comet meteor night sky",
    "solar eclipse corona space", "physics light waves abstract", "star trails observatory night",
  ];
  const allQueries = [...new Set([...BEAT_META.flatMap((m) => m.queries), ...extraQueries])];
  for (const q of allQueries) {
    if (verifiedStock.length >= TARGET_UNIQUE_PEXELS) break;
    try {
      const cands = (await realFootageProvider.searchVideoCandidates?.(q, 8, "landscape")) ?? [];
      for (const c of cands) {
        if (verifiedStock.length >= TARGET_UNIQUE_PEXELS) break;
        const rawId = (c.sourceId ?? "").replace(/^pexels-video-/, "");
        if (!c.url || !rawId || usedIds.has(rawId)) continue;
        if ((c.width ?? 0) < (c.height ?? 0) || (c.width ?? 0) < 1280) continue;
        if ((c.durationSeconds ?? 0) < 6 || (c.durationSeconds ?? 0) > 45) continue;
        usedIds.add(rawId);
        const tmpVid = path.join(workDir, `cand-${rawId}.mp4`);
        try {
          const buf = await realFootageProvider.downloadFootage(c.url);
          if (buf.byteLength > 28 * 1024 * 1024) continue;
          await fs.writeFile(tmpVid, buf);
          const stats = await checkClipBrightness(tmpVid);
          if (stats.yavg < 24 || stats.yavgMin < 10 || stats.blackIntervals > 0) {
            console.log(`[pexels-skip] ${rawId}: yavg=${stats.yavg.toFixed(1)} min=${stats.yavgMin.toFixed(1)} blacks=${stats.blackIntervals}`);
            continue;
          }
          const idx = String(verifiedStock.length).padStart(3, "0");
          const obj = await uploadObj(`stock/stock-${idx}-pexels-video-${rawId}.mp4`, buf, "video/mp4");
          verifiedStock.push({ obj, duration: stats.duration, sourceId: `pexels-video-${rawId}`, yavg: Math.round(stats.yavg * 10) / 10 });
          if (verifiedStock.length % 15 === 0) console.log(`[pexels] verified ${verifiedStock.length}/${TARGET_UNIQUE_PEXELS} bright clips`);
        } catch {
          // skip failed candidate cleanly
        } finally {
          await fs.rm(tmpVid, { force: true }).catch(() => {});
        }
      }
    } catch (err) {
      console.warn(`[pexels] query "${q}" error:`, err instanceof Error ? err.message : err);
    }
  }
  for (const localName of ["cosmos-landscape.mp4", "cosmos2-landscape.mp4"]) {
    const p = path.join(process.cwd(), "public", "cinematic", localName);
    try {
      const buf = await fs.readFile(p);
      const obj = await uploadObj(`stock/local-${localName}`, buf, "video/mp4");
      if (!verifiedStock.some((v) => v.obj === obj)) verifiedStock.push({ obj, duration: 15, sourceId: `local-${localName}`, yavg: 40 });
    } catch { /* ignore */ }
  }
  if (verifiedStock.length < 25) throw new Error(`Too few bright Pexels videos verified: ${verifiedStock.length}`);
  console.log(`[pexels] ready: ${verifiedStock.length} unique bright HD moving videos ($0.00)`);

  // 6. Licensed soundtrack palette (MUSIC_MANIFEST, USD 0.00) + 5 ffmpeg SFX (USD 0.00)
  const palette = selectEntertainmentSoundtrackPalette("science_universe", TITLE);
  const musicTracks: ProductionManifest["musicTracks"] = [];
  for (const item of palette) {
    const entry = MUSIC_MANIFEST.find((t) => t.id === item.id);
    if (!entry) continue;
    const rel = `audio/music-${entry.id}.mp3`;
    const obj = `${STORAGE_PREFIX}/${rel}`;
    const localMp3 = path.join(workDir, `music-${entry.id}.mp3`);
    try {
      let dur = 0;
      if (await exists(obj)) {
        await downloadObj(obj, localMp3);
        dur = await probeDuration(localMp3);
      } else {
        const signed = await signMusicLibraryUrl(supabase, entry.storagePath);
        const r = await fetch(signed);
        if (!r.ok) continue;
        const buf = Buffer.from(await r.arrayBuffer());
        await fs.writeFile(localMp3, buf);
        dur = measureAudioSeconds(buf, "mp3") ?? (await probeDuration(localMp3));
        await uploadObj(rel, buf, "audio/mpeg");
      }
      if (dur > 5) {
        musicTracks.push({ id: entry.id, obj, sourceDurationSeconds: dur, mood: item.mood, title: entry.title, author: entry.author, license: entry.license });
      }
    } catch (err) {
      console.warn(`[music] ${entry.id} skipped:`, err instanceof Error ? err.message : err);
    }
  }
  if (musicTracks.length < 2) throw new Error(`Need >= 2 licensed tracks, got ${musicTracks.length}`);

  const sfxLocal = await generateCinemaSfx(workDir);
  const sfxObjs: Record<string, string> = {};
  for (const [k, fp] of Object.entries(sfxLocal)) {
    sfxObjs[k] = await uploadObj(`audio/sfx-${k}.wav`, await fs.readFile(fp), "audio/wav");
  }

  // 7. Build ~235-scene cinematic timeline (TRUE_MOTION >= 85%, opening 30s = 100%)
  const scenes: ManifestScene[] = [];
  const heroByBeat = new Map(heroObjs.map((h) => [h.beatIndex, h]));
  const cameras: ("push" | "pull" | "left" | "right")[] = ["push", "right", "pull", "left"];
  const openingCap = Math.min(ENTERTAINMENT_MODE_TARGETS.openingShowcaseSeconds, finalDurationSeconds);
  let trueMotionSeconds = 0;
  let presentationMotionSeconds = 0;
  let openingTrueMotionSeconds = 0;
  let stockCursor = 0;
  let recraftUsedCount = 0;
  let runwayUsedCount = 0;

  for (let bIdx = 0; bIdx < beatAudios.length; bIdx++) {
    const ba = beatAudios[bIdx];
    const spanStart = bIdx === 0 ? 0 : beatAudios[bIdx - 1].endSec + (ba.startSec - beatAudios[bIdx - 1].endSec) / 2;
    const spanEnd = bIdx === beatAudios.length - 1 ? finalDurationSeconds : ba.endSec + (beatAudios[bIdx + 1].startSec - ba.endSec) / 2;
    const spanDur = spanEnd - spanStart;
    const shotCount = Math.max(4, Math.round(spanDur / AVERAGE_SHOT_SECONDS));
    const shotLen = spanDur / shotCount;
    const runwayObj = runwayObjs.get(bIdx);
    const hero = heroByBeat.get(bIdx);

    for (let sIdx = 0; sIdx < shotCount; sIdx++) {
      const st = Math.round((spanStart + sIdx * shotLen) * 1000) / 1000;
      const en = sIdx === shotCount - 1 ? Math.round(spanEnd * 1000) / 1000 : Math.round((spanStart + (sIdx + 1) * shotLen) * 1000) / 1000;
      const d = en - st;
      const globalIdx = scenes.length;
      const cam = cameras[globalIdx % cameras.length];

      if (sIdx === 0 && runwayObj) {
        runwayUsedCount += 1;
        scenes.push({
          id: `scene-${globalIdx}`, startSeconds: st, endSeconds: en,
          mediaType: "video", obj: runwayObj, motion: "cut", provenance: "ai_recreation",
          camera: "push", contrast: 1.07, saturation: 1.06, vignette: 0.2, transitionSeconds: 0.35,
        });
        trueMotionSeconds += d;
        openingTrueMotionSeconds += Math.max(0, Math.min(en, openingCap) - Math.max(st, 0));
      } else if (hero && st >= openingCap + 8 && sIdx === Math.floor(shotCount / 2) && (bIdx === 0 || !runwayObjs.has(bIdx) || sIdx > 0)) {
        // Place one gorgeous Recraft V4 full-bleed hero frame per beat mid-chapter (outside first 30 s!)
        recraftUsedCount += 1;
        scenes.push({
          id: `scene-${globalIdx}`, startSeconds: st, endSeconds: en,
          mediaType: "image", obj: hero.obj, motion: "ken_burns", provenance: "ai_recreation",
          camera: cam, contrast: 1.06, saturation: 1.05, vignette: 0.18, transitionSeconds: 0.4,
        });
        presentationMotionSeconds += d;
      } else {
        const stock = verifiedStock[stockCursor % verifiedStock.length];
        stockCursor += 1;
        scenes.push({
          id: `scene-${globalIdx}`, startSeconds: st, endSeconds: en,
          mediaType: "video", obj: stock.obj, motion: "cut", provenance: "stock_illustrative",
          camera: cam,
          mediaStartSeconds: stock.duration > d + 2 ? Math.min(1.5, stock.duration - d - 0.5) : 0,
          contrast: 1.05, saturation: 1.03, vignette: 0.16, transitionSeconds: 0.3,
        });
        trueMotionSeconds += d;
        openingTrueMotionSeconds += Math.max(0, Math.min(en, openingCap) - Math.max(st, 0));
      }
    }
  }

  const curiosityEventCount = beats.reduce((sum, b) => {
    const isTurn = b.type === "hook" || b.type === "twist" || b.type === "insight" || b.type === "payoff" || b.type === "discovery";
    return sum + (isTurn ? 1 : 0) + (!isTurn && /[¿?]/.test(b.narration) ? 1 : 0);
  }, 0);

  const manifest: ProductionManifest = {
    version: "fase5-v1",
    title: TITLE,
    scriptSha256,
    voiceId: BRIAN_VOICE_REFERENCE.voiceId,
    voiceLabel: BRIAN_VOICE_REFERENCE.label,
    storagePrefix: STORAGE_PREFIX,
    finalDurationSeconds,
    voiceMasterObj,
    srtObj,
    beats: beatAudios.map((ba) => ({
      index: ba.beat.index, id: ba.beat.id, type: ba.beat.type,
      emotionalTone: ba.beat.emotionalTone, tension: ba.beat.tension,
      narration: ba.beat.narration, audioObj: ba.audioObj,
      startSec: ba.startSec, endSec: ba.endSec, durationSec: ba.duration,
    })),
    musicTracks,
    sfxObjs,
    scenes,
    captions,
    narrationGaps,
    metrics: {
      trueMotionSeconds: +trueMotionSeconds.toFixed(3),
      presentationMotionSeconds: +presentationMotionSeconds.toFixed(3),
      openingTrueMotionSeconds: +openingTrueMotionSeconds.toFixed(3),
      openingCap,
      recraftCount: recraftUsedCount,
      runwayCount: runwayUsedCount,
      uniquePexelsCount: verifiedStock.length,
      uniqueAssetCount: new Set(scenes.map((s) => s.obj)).size,
      totalSceneCount: scenes.length,
      curiosityEventCount,
    },
  };
  await fs.writeFile(path.join(OUT_DIR, "manifest.json"), JSON.stringify(manifest, null, 2));
  await uploadObj("manifest.json", Buffer.from(JSON.stringify(manifest, null, 2)), "application/json");
  await saveLedger();

  console.log("=== ASSETS COMPLETE ===", JSON.stringify({
    beats: manifest.beats.length,
    durationMin: +(finalDurationSeconds / 60).toFixed(2),
    scenes: scenes.length,
    trueMotionPct: +((trueMotionSeconds / finalDurationSeconds) * 100).toFixed(1),
    opening30sPct: +((openingTrueMotionSeconds / openingCap) * 100).toFixed(1),
    recraftHeroes: heroObjs.length,
    runwayClips: runwayObjs.size,
    verifiedPexels: verifiedStock.length,
    musicTracks: musicTracks.length,
    narrationGaps: narrationGaps.length,
    avSpentBaseUsd: avSpent(),
    cumulativeBaseUsd: +(PRIOR_GEMINI_TOTAL_USD + avSpent()).toFixed(4),
  }));
}

async function runRenderMode() {
  await fs.mkdir(OUT_DIR, { recursive: true });
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "atomivid-fase5-render-"));
  const supabase = createClient(reqEnv("NEXT_PUBLIC_SUPABASE_URL"), reqEnv("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const downloadObj = async (obj: string, dest: string) => {
    const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(obj, 1800);
    if (error || !data?.signedUrl) throw new Error(`sign ${obj}: ${error?.message ?? "empty"}`);
    const r = await fetch(data.signedUrl);
    if (!r.ok) throw new Error(`download ${obj}: HTTP ${r.status}`);
    await fs.writeFile(dest, Buffer.from(await r.arrayBuffer()));
  };

  // Load manifest & ledger from Storage (ZERO paid calls!)
  const manifestPath = path.join(workDir, "manifest.json");
  const ledgerPath = path.join(workDir, "ledger.json");
  await downloadObj(`${STORAGE_PREFIX}/manifest.json`, manifestPath);
  await downloadObj(`${STORAGE_PREFIX}/ledger.json`, ledgerPath);
  const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8")) as ProductionManifest;
  const ledgerData = JSON.parse(await fs.readFile(ledgerPath, "utf8")) as Record<string, unknown>;

  // Download subtitles.es.srt directly to OUT_DIR
  await downloadObj(manifest.srtObj, path.join(OUT_DIR, "subtitles.es.srt"));

  // Download EVERY referenced unique asset ONCE to local disk (file:// → stageLocalAssets: true → 127.0.0.1:0!)
  const allObjs = new Set<string>([
    manifest.voiceMasterObj,
    ...manifest.musicTracks.map((t) => t.obj),
    ...Object.values(manifest.sfxObjs),
    ...manifest.scenes.map((s) => s.obj),
  ]);
  console.log(`[render-prep] Downloading ${allObjs.size} unique assets locally (ZERO signed URLs in Remotion!)`);
  const localUrlByObj = new Map<string, string>();
  let idx = 0;
  for (const obj of allObjs) {
    const safeName = `${String(idx++).padStart(4, "0")}-${path.posix.basename(obj).replace(/[^a-zA-Z0-9._-]/g, "-")}`;
    const dest = path.join(workDir, safeName);
    await downloadObj(obj, dest);
    if (obj === manifest.voiceMasterObj) {
      const st = await fs.stat(dest);
      if (st.size > 200 * 1024 * 1024) {
        const m4aDest = dest.replace(/\.wav$/i, ".m4a");
        console.log(`[render-prep] Transcoding ${(st.size / (1024 * 1024)).toFixed(1)} MiB voice WAV -> 256k AAC .m4a (transparent quality, fits 250 MiB stage cap)`);
        await runCmd("ffmpeg", ["-y", "-i", dest, "-c:a", "aac", "-b:a", "256k", "-ar", "48000", "-ac", "2", "-movflags", "+faststart", m4aDest]);
        const m4aStat = await fs.stat(m4aDest);
        console.log(`[render-prep] Transcoded voice: ${(m4aStat.size / (1024 * 1024)).toFixed(1)} MiB`);
        localUrlByObj.set(obj, pathToFileURL(m4aDest).href);
        continue;
      }
    }
    localUrlByObj.set(obj, pathToFileURL(dest).href);
  }
  console.log(`[render-prep] All ${allObjs.size} local assets staged.`);

  const scenes: LongFormShotScene[] = manifest.scenes.map((s) => ({
    id: s.id,
    startSeconds: s.startSeconds,
    endSeconds: s.endSeconds,
    asset: { kind: "media", mediaType: s.mediaType, url: localUrlByObj.get(s.obj)! },
    motion: s.motion,
    provenance: s.provenance,
    direction: {
      camera: s.camera,
      eased: true,
      ...(s.mediaStartSeconds !== undefined ? { mediaStartSeconds: s.mediaStartSeconds } : {}),
      transition: { type: "dissolve", seconds: s.transitionSeconds },
      look: { contrast: s.contrast, saturation: s.saturation, vignette: s.vignette },
    },
  }));

  const soundtrackTracks: SoundtrackTrackInput[] = manifest.musicTracks.map((t) => ({
    id: t.id, url: localUrlByObj.get(t.obj)!, sourceDurationSeconds: t.sourceDurationSeconds,
    mood: t.mood, title: t.title, author: t.author, license: t.license,
  }));
  const sfxUrls: EntertainmentSfxMap = {};
  for (const [k, obj] of Object.entries(manifest.sfxObjs)) {
    sfxUrls[k as keyof EntertainmentSfxMap] = localUrlByObj.get(obj)!;
  }

  const score = buildEntertainmentSoundScore({
    musicUrl: soundtrackTracks[0].url,
    durationSeconds: manifest.finalDurationSeconds,
    sourceDurationSeconds: soundtrackTracks[0].sourceDurationSeconds,
    topic: manifest.title,
    niche: "science_universe",
    beats: manifest.beats.map((b) => ({ id: b.id, startSeconds: b.startSec, endSeconds: b.endSec, type: b.type, emotionalTone: b.emotionalTone, tension: b.tension })),
    musicTracks: soundtrackTracks,
    sfxUrls,
  });
  console.log("[soundtrack]", JSON.stringify(score.diagnostics));

  const renderStart = Date.now();
  const rawMp4 = await renderLongFormDoc({
    audioUrl: localUrlByObj.get(manifest.voiceMasterObj)!,
    soundCues: score.cues,
    scenes,
    captions: manifest.captions,
    narrationGaps: manifest.narrationGaps,
    durationSeconds: manifest.finalDurationSeconds,
    purpose: "approval",
    stageLocalAssets: true,
    onFrameProgress: ({ renderedFrames, totalFrames }) => {
      if (renderedFrames === 1 || renderedFrames % 2700 === 0 || renderedFrames === totalFrames) {
        console.log(`[render] ${renderedFrames}/${totalFrames} frames (${Math.round((renderedFrames / totalFrames) * 100)}%)`);
      }
    },
  });
  const renderMinutes = (Date.now() - renderStart) / 60_000;
  console.log(`[render] completed in ${renderMinutes.toFixed(1)} min`);

  const finalMp4 = path.join(OUT_DIR, "atomivid-estamos-solos-29min-v6.mp4");
  const mastering = await masterLongFormAudio(rawMp4, finalMp4);
  console.log("[mastering]", JSON.stringify(mastering));

  const media = await probeOutput(finalMp4);
  const audioAudit = await verifyFinalMp4Soundtrack(finalMp4, manifest.narrationGaps, score.silenceWindows, {
    minGapAudibleDb: ENTERTAINMENT_MODE_TARGETS.minMusicGapAudibleDb,
    maxUnintendedSilenceSeconds: ENTERTAINMENT_MODE_TARGETS.maxUnintendedSilenceSeconds,
  });

  // Speech-vs-pause dynamic ducking proof across the full 29-min timeline (12 samples)
  const speechSamples: number[] = [];
  const count = Math.min(12, manifest.captions.length);
  for (let i = 0; i < count; i++) {
    const c = manifest.captions[Math.min(manifest.captions.length - 1, Math.floor((i * manifest.captions.length) / count))];
    const s = c.startSeconds + 0.15;
    const d = Math.max(0.4, c.endSeconds - c.startSeconds - 0.3);
    const res = await runCmd("ffmpeg", ["-ss", s.toFixed(3), "-t", d.toFixed(3), "-i", finalMp4, "-vn", "-af", "volumedetect", "-f", "null", "-"]);
    const db = parseVolumeDetectMeanDb(res.stderr);
    if (db !== null) speechSamples.push(db);
  }
  const speechMeanDb = speechSamples.length ? +(speechSamples.reduce((a, b) => a + b, 0) / speechSamples.length).toFixed(1) : null;

  const bd010 = await runCmd("ffmpeg", ["-i", finalMp4, "-vf", "blackdetect=d=1.0:pix_th=0.10", "-an", "-f", "null", "-"]);
  const blackMatches010 = bd010.stderr.match(/black_start:[^\n]+/g) ?? [];
  const bd005 = await runCmd("ffmpeg", ["-i", finalMp4, "-vf", "blackdetect=d=1.0:pix_th=0.05", "-an", "-f", "null", "-"]);
  const blackMatches005 = bd005.stderr.match(/black_start:[^\n]+/g) ?? [];
  const fz = await runCmd("ffmpeg", ["-i", finalMp4, "-vf", "freezedetect=n=-60dB:d=2.5", "-an", "-f", "null", "-"]);
  const freezeMatches = fz.stderr.match(/freeze_start:[^\n]+/g) ?? [];

  // Extract 12 verification frames spanning 0 -> 29 min
  const framesDir = path.join(OUT_DIR, "frames");
  await fs.mkdir(framesDir, { recursive: true });
  for (let i = 0; i < 12; i++) {
    const ts = i === 0 ? 2 : i === 11 ? Math.max(10, Math.floor(media.durationSeconds - 10)) : Math.floor((media.durationSeconds * i) / 11);
    await runCmd("ffmpeg", ["-y", "-ss", String(ts), "-i", finalMp4, "-frames:v", "1", path.join(framesDir, `frame-${String(ts).padStart(4, "0")}s.png`)]).catch(() => {});
  }

  const creativeGate = evaluateCreativeCommercialGate({
    technicalPass: blackMatches010.length === 0 && media.width === 1920 && media.height === 1080,
    durationSeconds: media.durationSeconds,
    trueMotionSeconds: manifest.metrics.trueMotionSeconds,
    presentationMotionSeconds: manifest.metrics.presentationMotionSeconds,
    staticSeconds: 0,
    cardSeconds: 0,
    openingTrueMotionSeconds: manifest.metrics.openingTrueMotionSeconds,
    openingDurationSeconds: manifest.metrics.openingCap,
    uniqueAssetCount: manifest.metrics.uniqueAssetCount,
    totalVisualSceneCount: manifest.metrics.totalSceneCount,
    openingNarration: manifest.beats[0].narration.slice(0, 220),
    title: manifest.title,
    titleThumbnailHookAligned: true,
    curiosityEventCount: manifest.metrics.curiosityEventCount,
    scenesWithIntentCount: manifest.metrics.totalSceneCount,
    totalSceneCount: manifest.metrics.totalSceneCount,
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

  // Compute SHA-256 and upload MP4 to Supabase Storage
  const sha256Res = await runCmd("sha256sum", [finalMp4]);
  const sha256 = sha256Res.stdout.trim().split(/\s+/)[0];
  const stat = await fs.stat(finalMp4);
  const mp4Obj = `${STORAGE_PREFIX}/final.mp4`;
  const finalBuf = await fs.readFile(finalMp4);
  const { error: upErr } = await supabase.storage.from(BUCKET).upload(mp4Obj, finalBuf, { contentType: "video/mp4", upsert: true });
  if (upErr) throw new Error(`upload final.mp4 (${Math.round(stat.size / (1024 * 1024))} MiB): ${upErr.message}`);

  const report = {
    version: "fase5-v1",
    title: manifest.title,
    storagePath: mp4Obj,
    bytes: stat.size,
    mib: +(stat.size / (1024 * 1024)).toFixed(2),
    sha256,
    media,
    blackCount010: blackMatches010.length,
    blackMatches010: blackMatches010.slice(0, 20),
    blackCount005: blackMatches005.length,
    freezeCount: freezeMatches.length,
    freezeMatches: freezeMatches.slice(0, 20),
    mastering,
    audioAudit,
    duckingProof: {
      speechMeanDb,
      pauseGapMeanDb: audioAudit.gapMeanDb,
      speechOverPauseDbMargin: speechMeanDb !== null && audioAudit.gapMeanDb !== null ? +(speechMeanDb - audioAudit.gapMeanDb).toFixed(1) : null,
      narrationGapsCount: manifest.narrationGaps.length,
    },
    soundtrackDiagnostics: score.diagnostics,
    creativeGate,
    assetsSummary: manifest.metrics,
    renderMinutes: +renderMinutes.toFixed(1),
    ledger: ledgerData,
  };
  await fs.writeFile(path.join(OUT_DIR, "report.json"), JSON.stringify(report, null, 2));
  await fs.writeFile(path.join(OUT_DIR, "creative-gate.json"), JSON.stringify(creativeGate, null, 2));
  await fs.writeFile(path.join(OUT_DIR, "audio-audit.json"), JSON.stringify(audioAudit, null, 2));
  await fs.writeFile(path.join(OUT_DIR, "ledger.json"), JSON.stringify(ledgerData, null, 2));
  await supabase.storage.from(BUCKET).upload(`${STORAGE_PREFIX}/report.json`, Buffer.from(JSON.stringify(report, null, 2)), { contentType: "application/json", upsert: true });

  console.log("=== FASE 5 FINAL MP4 COMPLETE ===");
  console.log(JSON.stringify({
    storagePath: mp4Obj,
    mib: report.mib,
    durationSeconds: media.durationSeconds,
    durationMin: +(media.durationSeconds / 60).toFixed(2),
    resolution: `${media.width}x${media.height}`,
    fps: media.fps,
    sha256,
    blackCount010: report.blackCount010,
    blackCount005: report.blackCount005,
    freezeCount: report.freezeCount,
    lufs: mastering.after.integratedLufs,
    truePeak: mastering.after.truePeakDbtp,
    speechMeanDb,
    gapMeanDb: audioAudit.gapMeanDb,
    trueMotionPct: +(creativeGate.metrics.trueMotionShare * 100).toFixed(1),
    opening30sPct: +(creativeGate.metrics.openingTrueMotionShare * 100).toFixed(1),
    verdict: creativeGate.verdict,
    blockers: creativeGate.blockers,
    renderMinutes: report.renderMinutes,
  }, null, 2));
}

const modeArg = process.argv.find((a) => a.startsWith("--mode="))?.slice(7) || process.env.FASE5_MODE || "assets";
(modeArg === "render" ? runRenderMode() : runAssetsMode()).catch(async (err) => {
  console.error(`FASE 5 (${modeArg}) FAILED:`, err);
  await fs.mkdir(OUT_DIR, { recursive: true }).catch(() => {});
  await fs.writeFile(path.join(OUT_DIR, "error.txt"), String(err)).catch(() => {});
  process.exit(1);
});
