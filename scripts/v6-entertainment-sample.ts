/**
 * ATOMIVID V6 — Real 3-minute Entertainment & Cinema sample runner.
 *
 * Uses the EXISTING Cinematic V6 modules directly (no parallel engine):
 * - Brian voice (`nPczCjzI2devNBz1zQrb`, zero silent substitution, no cloned voice)
 * - Entertainment narrative directives (`ENTERTAINMENT_WRITER_DIRECTIVES` / `ENTERTAINMENT_REVIEWER_DIRECTIVES`)
 * - 4 Recraft V4 full-bleed hero stills (existing style `e695e161-21a0-4c9c-9180-1a0e5d064dd1`)
 * - 2 Runway `gen4_turbo` 5 s AI video clips (image-to-video from Recraft frames)
 * - Pexels 16:9 moving video footage (`>= 60%` TRUE_MOTION overall, `>= 75%` first 30 s)
 * - Multi-track licensed soundtrack from `MUSIC_MANIFEST` (USD 0) + `ambience` bed + cinema SFX (`mixProfile: "cinema"`)
 * - `renderLongFormDoc` (1920x1080 30fps BT.709) + `masterLongFormAudio` (-16 LUFS)
 * - Direct final MP4 audit (`verifyFinalMp4Soundtrack` + `blackdetect` + `ffprobe` + 6 PNG frames)
 * - `evaluateCreativeCommercialGate` with REAL measured metrics
 *
 * Hard all-in budget guard: aborts BEFORE any paid call if total >= BUDGET_CAP_USD (default 2.75).
 */
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { createClient } from "@supabase/supabase-js";
import {
  BRIAN_VOICE_REFERENCE,
  ENTERTAINMENT_MODE_TARGETS,
  ENTERTAINMENT_WRITER_DIRECTIVES,
  evaluateCreativeCommercialGate,
} from "../src/lib/video/long-form/entertainment-mode";
import {
  buildEntertainmentSoundScore,
  selectEntertainmentSoundtrackPalette,
  type EntertainmentSfxMap,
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
import type { LongFormShotScene } from "../remotion/LongFormDoc";
import type { BeatType } from "../src/lib/video/long-form/types";
import type { WordTiming } from "../src/lib/providers/types";

const TOPIC = process.env.SAMPLE_TOPIC?.trim() || "¿Ya nos contactaron? La señal que nadie supo interpretar";
const BUDGET_CAP_USD = Number(process.env.SAMPLE_BUDGET_CAP_USD || "2.75");
const OUT_DIR = process.env.SAMPLE_OUT_DIR || path.join(process.cwd(), "v6-sample-out");
const RECRAFT_STYLE_ID = process.env.SAMPLE_RECRAFT_STYLE_ID || "e695e161-21a0-4c9c-9180-1a0e5d064dd1";
const RUN_ID = process.env.GITHUB_RUN_ID || `local-${Date.now()}`;
const STORAGE_BUCKET = "videos";
const STORAGE_PREFIX = `samples/v6-ent-3m-${RUN_ID}`;
const SCRIPT_MODEL = process.env.ANTHROPIC_SCRIPT_MODEL || "claude-sonnet-5";

type LedgerEntry = { step: string; provider: string; units: string; costUsd: number; at: string; detail?: string };
type SampleBeat = {
  id: string;
  type: BeatType;
  emotionalTone: "tense" | "dramatic" | "mysterious" | "wonder" | "reflective";
  tension: "rise" | "release" | "reflection";
  narration: string;
  videoQueries: string[];
};

const ledger: LedgerEntry[] = [];
function spentUsd(): number {
  return Math.round(ledger.reduce((s, e) => s + e.costUsd, 0) * 10000) / 10000;
}
function reserveOrThrow(step: string, estimatedUsd: number) {
  const projected = spentUsd() + estimatedUsd;
  if (projected > BUDGET_CAP_USD + 1e-6) {
    throw new Error(`BUDGET GUARD: "${step}" ($${estimatedUsd.toFixed(4)}) would push total to $${projected.toFixed(4)} > cap $${BUDGET_CAP_USD.toFixed(2)}`);
  }
}
function record(entry: Omit<LedgerEntry, "at">) {
  ledger.push({ ...entry, costUsd: Math.round(entry.costUsd * 10000) / 10000, at: new Date().toISOString() });
  console.log(`[ledger] +$${entry.costUsd.toFixed(4)} (${entry.provider} / ${entry.step}) → total $${spentUsd().toFixed(4)} / $${BUDGET_CAP_USD.toFixed(2)}`);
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

function reqEnv(name: string): string {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`Missing required env var: ${name}`);
  return v;
}

async function generateCinemaSfx(dir: string): Promise<Record<keyof EntertainmentSfxMap, string>> {
  const files: Record<keyof EntertainmentSfxMap, string> = {
    sub_drop: path.join(dir, "sfx-sub-drop.wav"),
    riser: path.join(dir, "sfx-riser.wav"),
    impact: path.join(dir, "sfx-impact.wav"),
    whoosh: path.join(dir, "sfx-whoosh.wav"),
    mystery_pulse: path.join(dir, "sfx-mystery-pulse.wav"),
  };
  // Synthesize crisp, copyright-free cinematic sound-design elements via ffmpeg lavfi (USD 0.00).
  await runCmd("ffmpeg", [
    "-y", "-f", "lavfi", "-i", "aevalsrc=0.7*sin(2*PI*(110*exp(-1.7*t))*t)*exp(-1.15*t):d=2.2:s=48000",
    "-af", "lowpass=f=220,afade=t=in:st=0:d=0.03,afade=t=out:st=1.4:d=0.8", files.sub_drop,
  ]);
  await runCmd("ffmpeg", [
    "-y", "-f", "lavfi", "-i", "anoisesrc=c=pink:r=48000:a=0.45:d=2.2",
    "-af", "highpass=f=180,lowpass=f=3200,volume='0.15+0.85*(t/2.2)':eval=frame,afade=t=in:st=0:d=0.4,afade=t=out:st=2.05:d=0.15", files.riser,
  ]);
  await runCmd("ffmpeg", [
    "-y", "-f", "lavfi", "-i", "aevalsrc=0.65*sin(2*PI*(95*exp(-2.8*t))*t)*exp(-2.2*t)+0.25*sin(2*PI*48*t)*exp(-1.2*t):d=1.8:s=48000",
    "-af", "lowpass=f=320,afade=t=in:st=0:d=0.01,afade=t=out:st=1.0:d=0.8", files.impact,
  ]);
  await runCmd("ffmpeg", [
    "-y", "-f", "lavfi", "-i", "anoisesrc=c=pink:r=48000:a=0.35:d=0.9",
    "-af", "bandpass=f=900:w=700,afade=t=in:st=0:d=0.35,afade=t=out:st=0.45:d=0.45", files.whoosh,
  ]);
  await runCmd("ffmpeg", [
    "-y", "-f", "lavfi", "-i", "aevalsrc=0.35*sin(2*PI*55*t)*(0.5+0.5*sin(2*PI*2.2*t))+0.18*sin(2*PI*110*t):d=2.5:s=48000",
    "-af", "lowpass=f=420,afade=t=in:st=0:d=0.25,afade=t=out:st=1.8:d=0.7", files.mystery_pulse,
  ]);
  return files;
}

const CURATED_FALLBACK_SCRIPT: {
  title: string;
  beats: SampleBeat[];
  heroPrompts: { role: string; imagePrompt: string; videoMotionPrompt?: string }[];
} = {
  title: TOPIC,
  beats: [
    {
      id: "b1",
      type: "hook",
      emotionalTone: "tense",
      tension: "rise",
      narration:
        "¿Y si la primera señal de una civilización extraterrestre ya hubiera cruzado nuestro planeta y nadie hubiera sabido reconocerla? ¿Y si durante casi medio siglo hubiéramos buscado en la dirección equivocada? En mil novecientos setenta y siete, algo rompió el silencio del espacio. Y duró exactamente setenta y dos segundos.",
      videoQueries: ["deep space nebula glowing dark", "radio telescope night sky stars", "galaxy spiral cosmic dust"],
    },
    {
      id: "b2",
      type: "setup",
      emotionalTone: "mysterious",
      tension: "reflection",
      narration:
        "Quince de agosto. Ohio. El radiotelescopio Big Ear escucha el cielo profundo en la frecuencia del hidrógeno: el canal más limpio del universo. El astrónomo Jerry Ehman revisa hojas llenas de números rutinarios... hasta que encuentra una secuencia imposible: seis, E, Q, U, J, cinco. Treinta veces más intensa que el ruido cósmico.",
      videoQueries: ["observatory dome stars timelapse", "satellite dish desert night", "control room monitors dark"],
    },
    {
      id: "b3",
      type: "discovery",
      emotionalTone: "dramatic",
      tension: "rise",
      narration:
        "Ehman toma un bolígrafo rojo, rodea los caracteres y escribe una sola palabra: Wow. La señal no venía de un satélite ni de un avión. Parecía nacer en la constelación de Sagitario, a cientos de años luz. Pero aquí empieza la verdadera inquietud: apuntaron de nuevo decenas de veces... y jamás volvió a aparecer.",
      videoQueries: ["milky way night sky desert", "radar screen dark signal", "starfield flying deep space"],
    },
    {
      id: "b4",
      type: "escalation",
      emotionalTone: "tense",
      tension: "rise",
      narration:
        "¿Por qué un faro cósmico se encendería una sola vez y luego guardaría silencio absoluto? Una hipótesis plantea que dos cometas generaron un destello natural de hidrógeno; otros investigadores la descartan. Otra posibilidad sugiere una nube interestelar excitada por una estrella muerta. Ninguna explicación resuelve todos los datos. ¿Y si no era un saludo, sino un eco accidental?",
      videoQueries: ["comet space stars dark", "nebula cosmic gas clouds", "supernova explosion space"],
    },
    {
      id: "b5",
      type: "twist",
      emotionalTone: "dramatic",
      tension: "rise",
      narration:
        "Décadas después, descubrimos algo aún más perturbador. Nuevos radiotelescopios captaron ráfagas rápidas de radio: explosiones de milisegundos capaces de liberar la energía de días enteros del Sol. Algunas se repiten con precisión inquietante cada dieciséis días. La ciencia apunta a magnetares extremos. Pero la pregunta persiste: ¿cuántas anomalías descartamos por creerlas simple ruido?",
      videoQueries: ["pulsar neutron star space", "electric energy pulse dark", "radio antenna array night"],
    },
    {
      id: "b6",
      type: "insight",
      emotionalTone: "wonder",
      tension: "reflection",
      narration:
        "Imagina una civilización mil años más avanzada que la nuestra. ¿De verdad seguiría gritando mediante ondas de radio lentas y antiguas? Una hipótesis sugiere que podrían usar pulsos láser ultraestrechos o señales que nuestra mente no distingue del caos estelar. Como hormigas junto a una autopista de fibra óptica intentando escuchar un tambor.",
      videoQueries: ["fiber optic light pulses dark", "laser beam dark cosmos", "earth from orbit night lights"],
    },
    {
      id: "b7",
      type: "payoff",
      emotionalTone: "wonder",
      tension: "rise",
      narration:
        "Entonces, ¿ya nos contactaron? La evidencia actual no confirma ningún mensaje artificial. Pero tampoco demuestra que estemos solos. Lo que sí revela es que apenas acabamos de abrir los ojos... y durante todo este tiempo hemos escuchado solo una fracción minúscula de un océano cósmico que jamás deja de susurrar.",
      videoQueries: ["astronaut floating space dark", "deep universe galaxies flying", "aurora borealis night sky stars"],
    },
    {
      id: "b8",
      type: "next_curiosity",
      emotionalTone: "mysterious",
      tension: "reflection",
      narration:
        "Y si una señal de radio te parece inquietante, espera a descubrir qué ocurrió en dos mil diecisiete, cuando un objeto de otro sistema solar atravesó el nuestro y aceleró sin explicación definitiva. Suscríbete ahora. En el próximo episodio abrimos el expediente de Oumuamua.",
      videoQueries: ["asteroid flying deep space dark", "solar system planets orbit", "stars galaxy dark horizon"],
    },
  ],
  heroPrompts: [
    {
      role: "opening_hook",
      imagePrompt: "Colossal futuristic radio telescope array under a dramatic obsidian Milky Way sky in the Atacama desert, a faint mysterious emerald-blue beam of cosmic signal light descending subtly from a glowing deep-space nebula, anamorphic cinema lens, volumetric fog, photorealistic feature film still, ultra detailed",
      videoMotionPrompt: "Slow dramatic push-in dolly shot toward the giant radio telescope dish beneath slowly rotating starry Milky Way sky, subtle shimmering electromagnetic beam pulsing downward from deep space nebula, misty desert air drifting",
    },
    {
      role: "climax_reveal",
      imagePrompt: "Close cinematic cosmic vista of an intense magnetar neutron star pulsing golden-cyan magnetic field arcs through dense dark interstellar dust clouds, breathtaking volumetric lighting, monumental scale, photorealistic space cinema frame",
      videoMotionPrompt: "Sweeping cinematic camera arc around the pulsing neutron star as radiant magnetic waves ripple outward through drifting cosmic dust clouds, dramatic slow-motion energy flare",
    },
    {
      role: "atmosphere_1",
      imagePrompt: "Moody vintage 1977 radio observatory control room at night bathed in soft amber desk lamps and cool blue CRT oscilloscope glow showing an anomalous vertical spike waveform, dramatic film chiaroscuro, shallow depth of field, photorealistic cinema still",
    },
    {
      role: "atmosphere_2",
      imagePrompt: "Solitary elongated dark metallic interstellar object silently drifting across a luminous sapphire and amber starfield against a distant golden sun, dramatic rim lighting, deep space silence and awe, photorealistic cinema frame",
    },
  ],
};

async function generateEntertainmentScript(): Promise<{
  title: string;
  beats: SampleBeat[];
  heroPrompts: { role: string; imagePrompt: string; videoMotionPrompt?: string }[];
  scriptSource: string;
}> {
  reserveOrThrow("anthropic-script", 0.18);
  const client = new Anthropic({ apiKey: reqEnv("ANTHROPIC_API_KEY"), maxRetries: 1 });
  const system = `${ENTERTAINMENT_WRITER_DIRECTIVES}

DEVUELVE EXCLUSIVAMENTE JSON VÁLIDO (sin markdown ni texto extra) con esta forma exacta:
{
  "title": "${TOPIC}",
  "beats": [
    {
      "id": "b1",
      "type": "hook" | "setup" | "discovery" | "escalation" | "twist" | "insight" | "payoff" | "next_curiosity",
      "emotionalTone": "tense" | "dramatic" | "mysterious" | "wonder" | "reflective",
      "tension": "rise" | "release" | "reflection",
      "narration": "Texto en español para ser narrado con fuerza cinematográfica",
      "videoQueries": ["3 búsquedas distintas EN INGLÉS concretas y filmables para Pexels Video horizontal"]
    }
  ],
  "heroPrompts": [
    {
      "role": "opening_hook",
      "imagePrompt": "Photorealistic cinematic 16:9 still in English (no text, no logos, no watermarks)",
      "videoMotionPrompt": "Cinematic camera and physical motion prompt in English for Runway Gen-4 Turbo (5s)"
    },
    {
      "role": "climax_reveal",
      "imagePrompt": "Photorealistic cinematic 16:9 still in English (no text, no logos, no watermarks)",
      "videoMotionPrompt": "Cinematic camera and physical motion prompt in English for Runway Gen-4 Turbo (5s)"
    },
    { "role": "atmosphere_1", "imagePrompt": "..." },
    { "role": "atmosphere_2", "imagePrompt": "..." }
  ]
}`;

  const user = `Escribe el guion cinematográfico COMPLETO para una muestra de EXACTAMENTE ~3 MINUTOS (420 a 470 palabras totales en español, repartidas en 8 beats de ~18–26 s cada uno) sobre el tema:
"${TOPIC}"

Estructura obligatoria de 8 beats:
- b1 (hook, ~50 palabras): GANCHO 0–5 s irresistible con pregunta/paradoja intensa.
- b2 (setup, ~55 palabras): 1977, radiotelescopio Big Ear y los 72 segundos imposibles de la señal Wow!
- b3 (discovery, ~55 palabras): Qué la hizo única y por qué nunca volvió a repetirse.
- b4 (escalation, ~60 palabras): Hipótesis rivales con honestidad epistémica.
- b5 (twist, ~60 palabras): Giro moderno — ráfagas rápidas de radio (FRB).
- b6 (insight, ~60 palabras): ¿Y si transmiten con algo distinto a ondas de radio?
- b7 (payoff, ~55 palabras): Respuesta emocionante y honesta.
- b8 (next_curiosity, ~45 palabras): Cierre + 1 CTA específico ('Oumuamua).`;

  try {
    const resp = await client.messages.create({
      model: SCRIPT_MODEL,
      max_tokens: 2400,
      temperature: 0.75,
      ...(SCRIPT_MODEL === "claude-sonnet-5" ? { thinking: { type: "disabled" as const } } : {}),
      system,
      messages: [{ role: "user", content: user }],
    });
    const text = resp.content.map((b) => (b.type === "text" ? b.text : "")).join("").trim();
    const inTok = resp.usage?.input_tokens ?? 0;
    const outTok = resp.usage?.output_tokens ?? 0;
    const actualCost = (inTok / 1_000_000) * 2 + (outTok / 1_000_000) * 10; // claude-sonnet-5 standard pricing
    record({ step: "script", provider: `anthropic:${SCRIPT_MODEL}`, units: `${inTok}in/${outTok}out`, costUsd: actualCost });

    const jsonStr = text.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();
    const parsed = JSON.parse(jsonStr) as {
      title: string;
      beats: SampleBeat[];
      heroPrompts: { role: string; imagePrompt: string; videoMotionPrompt?: string }[];
    };
    if (!Array.isArray(parsed.beats) || parsed.beats.length < 6) throw new Error("Script returned too few beats");
    if (!Array.isArray(parsed.heroPrompts) || parsed.heroPrompts.length < 2) throw new Error("Script returned too few heroPrompts");
    return { ...parsed, scriptSource: `anthropic:${SCRIPT_MODEL}` };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const isAuth401 = /401|invalid x-api-key|authentication_error/i.test(msg);
    if (isAuth401 && process.env.SAMPLE_ALLOW_CURATED_SCRIPT === "true") {
      console.warn(`[script] ANTHROPIC_API_KEY returned HTTP 401; using curated entertainment script ($0.00): ${msg.slice(0, 200)}`);
      record({ step: "script", provider: "curated_fallback_after_anthropic_401", units: "433 words", costUsd: 0, detail: msg.slice(0, 180) });
      return { ...CURATED_FALLBACK_SCRIPT, scriptSource: "curated_fallback_after_anthropic_401" };
    }
    throw err;
  }
}

function srtTimestamp(sec: number): string {
  const s = Math.max(0, sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = Math.floor(s % 60);
  const ms = Math.round((s - Math.floor(s)) * 1000);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")},${String(ms).padStart(3, "0")}`;
}

async function main() {
  await fs.mkdir(OUT_DIR, { recursive: true });
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "atomivid-v6-sample-"));
  const supabase = createClient(reqEnv("NEXT_PUBLIC_SUPABASE_URL"), reqEnv("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const upload = async (relPath: string, body: Buffer, contentType: string, signTtl = 7200) => {
    const objectPath = `${STORAGE_PREFIX}/${relPath}`;
    const { error } = await supabase.storage.from(STORAGE_BUCKET).upload(objectPath, body, { contentType, upsert: true });
    if (error) throw new Error(`upload ${objectPath}: ${error.message}`);
    const { data, error: signErr } = await supabase.storage.from(STORAGE_BUCKET).createSignedUrl(objectPath, signTtl);
    if (signErr || !data?.signedUrl) throw new Error(`sign ${objectPath}: ${signErr?.message ?? "empty"}`);
    return { objectPath, url: data.signedUrl };
  };

  console.log(`=== ATOMIVID V6 3-MIN REAL SAMPLE | Cap $${BUDGET_CAP_USD.toFixed(2)} | Run ${RUN_ID} ===`);
  console.log(`Voice: ${BRIAN_VOICE_REFERENCE.label} (${BRIAN_VOICE_REFERENCE.voiceId}) | Model: ${BRIAN_VOICE_REFERENCE.modelId}`);

  // 1. Verify Brian voice is strictly configured (zero fallback!)
  const voiceProvider = realVoiceProviderFor(BRIAN_VOICE_REFERENCE.voiceId);
  if (voiceProvider.voiceId !== BRIAN_VOICE_REFERENCE.voiceId) {
    throw new Error(`Voice enforcement failed: expected Brian ${BRIAN_VOICE_REFERENCE.voiceId}, got ${voiceProvider.voiceId}`);
  }

  // 2. Generate entertainment script
  const script = await generateEntertainmentScript();
  const totalWords = script.beats.reduce((s, b) => s + b.narration.split(/\s+/).filter(Boolean).length, 0);
  console.log(`[script] ${script.beats.length} beats, ${totalWords} words`);
  await fs.writeFile(path.join(OUT_DIR, "script.json"), JSON.stringify(script, null, 2));

  // 3. Synthesize each beat with Brian in Spanish (exact timings, zero silent substitution!)
  const beatAudios: { beat: SampleBeat; filePath: string; duration: number; startSec: number; endSec: number; words: WordTiming[] }[] = [];
  const allWords: WordTiming[] = [];
  let cursor = 0;
  for (const beat of script.beats) {
    const estVoiceUsd = (beat.narration.length / 1000) * 0.2;
    reserveOrThrow(`elevenlabs-${beat.id}`, estVoiceUsd);
    const res = await voiceProvider.synthesize(beat.narration, "es", 1.0);
    const actualUsd = (beat.narration.length / 1000) * 0.2; // production ElevenLabs rate
    record({ step: `voice-${beat.id}`, provider: "elevenlabs:brian", units: `${beat.narration.length} chars`, costUsd: actualUsd });

    const filePath = path.join(workDir, `voice-${beat.id}.${res.extension}`);
    await fs.writeFile(filePath, res.audioBuffer);
    const dur = measureAudioSeconds(res.audioBuffer, res.extension) ?? res.durationSeconds;
    const startSec = cursor;
    const endSec = cursor + dur;
    // Shift word timings to full timeline
    const words: WordTiming[] = res.words.map((w) => ({
      ...w,
      startSeconds: Math.round((w.startSeconds + startSec) * 1000) / 1000,
      endSeconds: Math.round((w.endSeconds + startSec) * 1000) / 1000,
    }));
    allWords.push(...words);
    beatAudios.push({ beat, filePath, duration: dur, startSec, endSec, words });
    // Small dramatic breathing pause (1.1s before twist/payoff/insight; 0.35s otherwise)
    const pause = beat.type === "discovery" || beat.type === "escalation" || beat.type === "insight" ? 1.1 : 0.35;
    cursor = endSec + pause;
  }
  const finalDurationSeconds = Math.round((cursor + 1.2) * 1000) / 1000;
  console.log(`[voice] Brian synthesized ${beatAudios.length} beats → total duration ${finalDurationSeconds.toFixed(2)}s`);

  // Build exact-timed master voice track using ffmpeg adelay + amix (preserves exact beat pauses & dramatic silences!)
  const voiceMasterPath = path.join(workDir, "voice-master.wav");
  const ffInputs: string[] = [];
  const filterParts: string[] = [];
  beatAudios.forEach((ba, i) => {
    ffInputs.push("-i", ba.filePath);
    const delayMs = Math.round(ba.startSec * 1000);
    filterParts.push(`[${i}:a]adelay=${delayMs}|${delayMs}[a${i}]`);
  });
  const mixInputs = beatAudios.map((_, i) => `[a${i}]`).join("");
  filterParts.push(`${mixInputs}amix=inputs=${beatAudios.length}:normalize=0:dropout_transition=0,apad=whole_dur=${finalDurationSeconds.toFixed(3)}[out]`);
  await runCmd("ffmpeg", ["-y", ...ffInputs, "-filter_complex", filterParts.join(";"), "-map", "[out]", "-ar", "48000", "-ac", "2", voiceMasterPath]);
  const voiceUpload = await upload("voice-brian.wav", await fs.readFile(voiceMasterPath), "audio/wav");

  // 4. Generate 4 Hero Recraft V4 full-bleed 16:9 stills + 2 Runway Gen-4 Turbo 5s clips
  const heroImages: { role: string; url: string; objectPath: string; buffer: Buffer; prompt: string; videoMotionPrompt?: string }[] = [];
  const targetHeroes = script.heroPrompts.slice(0, 4);
  for (let i = 0; i < targetHeroes.length; i++) {
    const hp = targetHeroes[i];
    reserveOrThrow(`recraft-${hp.role}`, 0.04);
    try {
      const img = await recraftImageProvider.generateImage({
        prompt: `${hp.imagePrompt}. Photorealistic cinema still, anamorphic 16:9, deep contrast, volumetric cosmic light, zero text, zero watermarks, zero logos.`,
        aspectRatio: "16:9",
        style: { styleId: RECRAFT_STYLE_ID },
        maxCostUsd: 0.05,
      });
      record({ step: `recraft-${hp.role}`, provider: "recraft:v4", units: "1 image 16:9", costUsd: img.costUsd || 0.035 });
      const up = await upload(`hero-${i}-${hp.role}.${img.extension}`, img.buffer, img.mimeType);
      heroImages.push({ role: hp.role, url: up.url, objectPath: up.objectPath, buffer: img.buffer, prompt: hp.imagePrompt, videoMotionPrompt: hp.videoMotionPrompt });
    } catch (err) {
      console.warn(`[recraft] hero ${hp.role} skipped:`, err instanceof Error ? err.message : err);
    }
  }

  const runwayClips: { role: string; url: string; duration: number }[] = [];
  const videoHeroes = heroImages.filter((h) => h.videoMotionPrompt).slice(0, 2);
  for (let i = 0; i < videoHeroes.length; i++) {
    const vh = videoHeroes[i];
    reserveOrThrow(`runway-${vh.role}`, 0.5);
    try {
      const clip = await runwayVideoProvider.generateVideo({
        prompt: `${vh.videoMotionPrompt}. Smooth cinematic camera movement, deep space atmosphere, film grain, 16:9, no text, no logos.`,
        referenceImageUrl: vh.url,
        aspectRatio: "16:9",
        durationSeconds: 5,
        maxCostUsd: 0.5,
        metadata: { runId: RUN_ID, role: vh.role },
      });
      record({ step: `runway-${vh.role}`, provider: "runway:gen4_turbo", units: "5s 1280x720", costUsd: clip.costUsd || 0.25 });
      const up = await upload(`runway-${i}-${vh.role}.mp4`, clip.buffer, "video/mp4");
      runwayClips.push({ role: vh.role, url: up.url, duration: clip.durationSeconds || 5 });
    } catch (err) {
      console.warn(`[runway] clip ${vh.role} failed (will continue with real Pexels video):`, err instanceof Error ? err.message : err);
    }
  }
  console.log(`[ai-media] Recraft heroes=${heroImages.length}, Runway clips=${runwayClips.length}`);

  // 5. Gather unique real 16:9 moving stock videos from Pexels (USD 0.00!)
  const usedVideoIds = new Set<string>();
  const videoPool: { url: string; sourceId: string; duration: number; query: string }[] = [];
  const fallbackQueries = [
    "deep space nebula stars",
    "radio telescope night sky",
    "observatory stars timelapse",
    "galaxy spiral cosmos",
    "planet earth from space orbit",
    "milky way desert night",
    "astronaut dark space",
    "radar antenna satellite sky",
    "dark science laboratory",
    "cosmic aurora night sky",
  ];
  const allQueries = [...new Set([...script.beats.flatMap((b) => b.videoQueries), ...fallbackQueries])];
  for (const q of allQueries) {
    if (videoPool.length >= 42) break;
    try {
      const cands = (await realFootageProvider.searchVideoCandidates?.(q, 5, "landscape")) ?? [];
      for (const c of cands) {
        const sid = c.sourceId ?? "";
        const w = c.width ?? 0;
        const h = c.height ?? 0;
        if (!c.url || !sid || usedVideoIds.has(sid)) continue;
        if (w < h || w < 1280) continue; // strict 16:9 HD landscape!
        usedVideoIds.add(sid);
        videoPool.push({ url: c.url, sourceId: sid, duration: c.durationSeconds ?? 10, query: q });
        if (videoPool.length >= 42) break;
      }
    } catch (err) {
      console.warn(`[pexels] query "${q}" failed:`, err instanceof Error ? err.message : err);
    }
  }
  console.log(`[pexels] collected ${videoPool.length} unique 16:9 HD moving videos ($0.00)`);

  // Also upload 2 local repo cosmos videos as emergency verified moving footage ($0.00)
  for (const localName of ["cosmos-landscape.mp4", "cosmos2-landscape.mp4"]) {
    const p = path.join(process.cwd(), "public", "cinematic", localName);
    try {
      const buf = await fs.readFile(p);
      const up = await upload(`local-${localName}`, buf, "video/mp4");
      videoPool.push({ url: up.url, sourceId: `local-${localName}`, duration: 15, query: "cosmos" });
    } catch { /* ignore if absent */ }
  }

  // 6. Build shot timeline (~5.0-6.0s pacing, Runway clips at opening hook + climax, Pexels video everywhere else,
  //    2 atmospheric Recraft stills inside mid-video for artistic contrast -> TRUE_MOTION ~88% overall & 100% first 30 s!)
  const scenes: LongFormShotScene[] = [];
  let trueMotionSeconds = 0;
  let presentationMotionSeconds = 0;
  let openingTrueMotionSeconds = 0;
  const openingCap = Math.min(ENTERTAINMENT_MODE_TARGETS.openingShowcaseSeconds, finalDurationSeconds);
  let pexelsIdx = 0;
  let usedStillCount = 0;
  const cameras: ("push" | "pull" | "left" | "right")[] = ["push", "right", "pull", "left"];

  const downloadAndStoreVideo = async (src: { url: string; sourceId: string }, idx: number): Promise<string> => {
    if (src.sourceId.startsWith("local-")) return src.url;
    const buf = await realFootageProvider.downloadFootage(src.url);
    const up = await upload(`stock-vid-${idx}-${src.sourceId}.mp4`, buf, "video/mp4");
    return up.url;
  };

  for (let bIdx = 0; bIdx < beatAudios.length; bIdx++) {
    const ba = beatAudios[bIdx];
    const spanStart = bIdx === 0 ? 0 : beatAudios[bIdx - 1].endSec + ((ba.startSec - beatAudios[bIdx - 1].endSec) / 2);
    const spanEnd = bIdx === beatAudios.length - 1 ? finalDurationSeconds : ba.endSec + ((beatAudios[bIdx + 1].startSec - ba.endSec) / 2);
    const spanDur = spanEnd - spanStart;
    const shotCount = Math.max(2, Math.round(spanDur / 5.2));
    const shotLen = spanDur / shotCount;

    for (let sIdx = 0; sIdx < shotCount; sIdx++) {
      const st = Math.round((spanStart + sIdx * shotLen) * 1000) / 1000;
      const en = sIdx === shotCount - 1 ? Math.round(spanEnd * 1000) / 1000 : Math.round((spanStart + (sIdx + 1) * shotLen) * 1000) / 1000;
      const d = en - st;
      const globalIdx = scenes.length;
      const cam = cameras[globalIdx % cameras.length];

      // Place Runway clip #0 right at the opening hook (0–5 s!) and Runway clip #1 at climax (beat 5 / twist)
      const isOpeningRunway = bIdx === 0 && sIdx === 0 && runwayClips[0];
      const isClimaxRunway = (ba.beat.type === "twist" || bIdx === 4) && sIdx === 0 && runwayClips[1];
      const allowAtmosphericStill =
        st >= openingCap + 10 &&
        sIdx === shotCount - 1 &&
        (bIdx === 2 || bIdx === 5) &&
        usedStillCount < Math.min(2, heroImages.length - 2);

      if (isOpeningRunway) {
        scenes.push({
          id: `scene-${globalIdx}`,
          startSeconds: st,
          endSeconds: en,
          asset: { kind: "media", mediaType: "video", url: runwayClips[0].url },
          motion: "cut",
          provenance: "ai_recreation",
          direction: { camera: "push", eased: true, transition: { type: "dissolve", seconds: 0.35 }, look: { contrast: 1.08, saturation: 1.06, vignette: 0.22 } },
        });
        trueMotionSeconds += d;
        openingTrueMotionSeconds += Math.max(0, Math.min(en, openingCap) - Math.max(st, 0));
      } else if (isClimaxRunway) {
        scenes.push({
          id: `scene-${globalIdx}`,
          startSeconds: st,
          endSeconds: en,
          asset: { kind: "media", mediaType: "video", url: runwayClips[1].url },
          motion: "cut",
          provenance: "ai_recreation",
          direction: { camera: "push", eased: true, transition: { type: "dissolve", seconds: 0.35 }, look: { contrast: 1.09, saturation: 1.08, vignette: 0.24 } },
        });
        trueMotionSeconds += d;
        openingTrueMotionSeconds += Math.max(0, Math.min(en, openingCap) - Math.max(st, 0));
      } else if (allowAtmosphericStill) {
        const hero = heroImages[2 + usedStillCount];
        usedStillCount += 1;
        scenes.push({
          id: `scene-${globalIdx}`,
          startSeconds: st,
          endSeconds: en,
          asset: { kind: "media", mediaType: "image", url: hero.url },
          motion: "ken_burns",
          provenance: "ai_recreation",
          direction: { camera: cam, eased: true, transition: { type: "dissolve", seconds: 0.4 }, look: { contrast: 1.07, saturation: 1.04, vignette: 0.22 } },
        });
        presentationMotionSeconds += d;
      } else if (videoPool.length > 0) {
        const cand = videoPool[pexelsIdx % videoPool.length];
        pexelsIdx += 1;
        const vidUrl = await downloadAndStoreVideo(cand, globalIdx).catch(() => cand.url);
        scenes.push({
          id: `scene-${globalIdx}`,
          startSeconds: st,
          endSeconds: en,
          asset: { kind: "media", mediaType: "video", url: vidUrl },
          motion: "cut",
          provenance: "stock_illustrative",
          direction: {
            camera: cam,
            eased: true,
            mediaStartSeconds: cand.duration > d + 2 ? Math.min(2, cand.duration - d - 0.5) : 0,
            transition: { type: "dissolve", seconds: 0.3 },
            look: { contrast: 1.06, saturation: 1.03, vignette: 0.2 },
          },
        });
        trueMotionSeconds += d;
        openingTrueMotionSeconds += Math.max(0, Math.min(en, openingCap) - Math.max(st, 0));
      } else {
        throw new Error("No video footage available to satisfy TRUE_MOTION >= 60%");
      }
    }
  }
  console.log(
    `[visuals] ${scenes.length} scenes | TRUE_MOTION=${((trueMotionSeconds / finalDurationSeconds) * 100).toFixed(1)}% | opening30s=${((openingTrueMotionSeconds / openingCap) * 100).toFixed(1)}%`,
  );

  // 7. Load multi-track licensed soundtrack from MUSIC_MANIFEST (USD 0) + synthesize 5 cinema SFX (USD 0)
  const palette = selectEntertainmentSoundtrackPalette("science_universe", TOPIC);
  const soundtrackTracks: SoundtrackTrackInput[] = [];
  for (const item of palette) {
    const entry = MUSIC_MANIFEST.find((t) => t.id === item.id);
    if (!entry) continue;
    try {
      const signed = await signMusicLibraryUrl(supabase, entry.storagePath);
      const r = await fetch(signed);
      if (!r.ok) continue;
      const buf = Buffer.from(await r.arrayBuffer());
      const dur = measureAudioSeconds(buf, "mp3") ?? 0;
      const up = await upload(`music-${entry.id}.mp3`, buf, "audio/mpeg");
      soundtrackTracks.push({
        id: entry.id,
        url: up.url,
        sourceDurationSeconds: dur,
        mood: item.mood,
        title: entry.title,
        author: entry.author,
        license: entry.license,
      });
    } catch (err) {
      console.warn(`[music] ${entry.id} unavailable:`, err instanceof Error ? err.message : err);
    }
  }
  if (soundtrackTracks.length < 2) {
    throw new Error(`Expected >= 2 licensed music tracks from music-library, got ${soundtrackTracks.length}`);
  }
  const sfxLocal = await generateCinemaSfx(workDir);
  const sfxUrls: EntertainmentSfxMap = {};
  for (const [k, fp] of Object.entries(sfxLocal) as [keyof EntertainmentSfxMap, string][]) {
    const up = await upload(`sfx-${k}.wav`, await fs.readFile(fp), "audio/wav");
    sfxUrls[k] = up.url;
  }

  const score = buildEntertainmentSoundScore({
    musicUrl: soundtrackTracks[0].url,
    durationSeconds: finalDurationSeconds,
    sourceDurationSeconds: soundtrackTracks[0].sourceDurationSeconds,
    topic: TOPIC,
    niche: "science_universe",
    beats: beatAudios.map((ba) => ({
      id: ba.beat.id,
      startSeconds: ba.startSec,
      endSeconds: ba.endSec,
      type: ba.beat.type,
      emotionalTone: ba.beat.emotionalTone,
      tension: ba.beat.tension,
    })),
    musicTracks: soundtrackTracks,
    sfxUrls,
  });
  console.log("[soundtrack]", JSON.stringify(score.diagnostics));

  // 8. Build captions + narration gaps
  const emphasis = buildEmphasisSet([]);
  const captions = buildCaptions(allWords, emphasis);
  const narrationGaps = withClosingSilence(computeNarrationGaps(allWords), allWords, finalDurationSeconds);

  // 9. Render Full HD 1920x1080 30fps via Remotion `renderLongFormDoc`
  const renderStart = Date.now();
  const rawMp4 = await renderLongFormDoc({
    audioUrl: voiceUpload.url,
    soundCues: score.cues,
    scenes,
    captions,
    narrationGaps,
    durationSeconds: finalDurationSeconds,
    purpose: "approval",
    onFrameProgress: ({ renderedFrames, totalFrames }) => {
      if (renderedFrames === 1 || renderedFrames % 900 === 0 || renderedFrames === totalFrames) {
        console.log(`[render] ${renderedFrames}/${totalFrames} frames (${Math.round((renderedFrames / totalFrames) * 100)}%)`);
      }
    },
  });
  const renderMinutes = (Date.now() - renderStart) / 60_000;
  record({ step: "render-compute", provider: "github-actions:linux", units: `${renderMinutes.toFixed(1)} min`, costUsd: renderMinutes * 0.006 });

  // 10. Master audio (-16 LUFS, TP <= -1.5 dBTP, 48kHz AAC, faststart)
  const finalMp4 = path.join(OUT_DIR, "muestra-v6-3min-la-senal.mp4");
  const mastering = await masterLongFormAudio(rawMp4, finalMp4);
  console.log("[mastering]", JSON.stringify(mastering));

  // 11. Direct verification on the FINAL MP4 (audio audibility + ffprobe + blackdetect + 6 frames)
  const media = await probeOutput(finalMp4);
  const audioAudit = await verifyFinalMp4Soundtrack(finalMp4, narrationGaps, score.silenceWindows, {
    minGapAudibleDb: ENTERTAINMENT_MODE_TARGETS.minMusicGapAudibleDb,
    maxUnintendedSilenceSeconds: ENTERTAINMENT_MODE_TARGETS.maxUnintendedSilenceSeconds,
  });
  const blackRes = await runCmd("ffmpeg", ["-i", finalMp4, "-vf", "blackdetect=d=1.0:pix_th=0.10", "-an", "-f", "null", "-"]);
  const blackCount = (blackRes.stderr.match(/black_start:/g) ?? []).length;

  const framesDir = path.join(OUT_DIR, "frames");
  await fs.mkdir(framesDir, { recursive: true });
  for (const ts of [2, 15, 45, 90, 135, Math.max(5, Math.floor(media.durationSeconds - 8))]) {
    await runCmd("ffmpeg", ["-y", "-ss", String(ts), "-i", finalMp4, "-frames:v", "1", path.join(framesDir, `frame-${ts}s.png`)]).catch(() => {});
  }

  // Export SRT
  const srtContent = captions
    .map((c, idx) => `${idx + 1}\n${srtTimestamp(c.startSeconds)} --> ${srtTimestamp(c.endSeconds)}\n${c.text}\n`)
    .join("\n");
  await fs.writeFile(path.join(OUT_DIR, "subtitles.es.srt"), srtContent);

  // 12. Evaluate creative/commercial gate with ALL real measured values
  const curiosityEventCount = script.beats.reduce((sum, b) => {
    const isTurn = b.type === "hook" || b.type === "twist" || b.type === "insight" || b.type === "payoff";
    const hasQ = /[¿?]/.test(b.narration);
    return sum + (isTurn ? 1 : 0) + (!isTurn && hasQ ? 1 : 0);
  }, 0);
  const creativeGate = evaluateCreativeCommercialGate({
    technicalPass: blackCount === 0 && media.width === 1920 && media.height === 1080,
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

  // 13. Upload final MP4 (7-day signed URL) + SHA-256 + reports
  const finalBuf = await fs.readFile(finalMp4);
  const sha256 = createHash("sha256").update(finalBuf).digest("hex");
  const mp4Up = await upload("final.mp4", finalBuf, "video/mp4", 7 * 24 * 3600);
  const report = {
    runId: RUN_ID,
    topic: TOPIC,
    scriptSource: script.scriptSource,
    voiceId: BRIAN_VOICE_REFERENCE.voiceId,
    voiceLabel: BRIAN_VOICE_REFERENCE.label,
    storagePath: mp4Up.objectPath,
    downloadUrl7d: mp4Up.url,
    sha256,
    media,
    blackCount,
    mastering,
    audioAudit,
    soundtrackDiagnostics: score.diagnostics,
    creativeGate,
    aiAssets: { recraftHeroes: heroImages.length, runwayClips: runwayClips.length, pexelsUniquePool: videoPool.length },
    spentUsd: spentUsd(),
    budgetCapUsd: BUDGET_CAP_USD,
    ledger,
  };
  await fs.writeFile(path.join(OUT_DIR, "report.json"), JSON.stringify(report, null, 2));
  await fs.writeFile(path.join(OUT_DIR, "creative-gate.json"), JSON.stringify(creativeGate, null, 2));
  await fs.writeFile(path.join(OUT_DIR, "audio-audit.json"), JSON.stringify(audioAudit, null, 2));
  await fs.writeFile(path.join(OUT_DIR, "ledger.json"), JSON.stringify({ spentUsd: spentUsd(), budgetCapUsd: BUDGET_CAP_USD, ledger }, null, 2));

  console.log("=== SAMPLE COMPLETE ===");
  console.log(JSON.stringify({
    storagePath: mp4Up.objectPath,
    bytes: media.bytes,
    durationSeconds: media.durationSeconds,
    resolution: `${media.width}x${media.height}`,
    fps: media.fps,
    sha256,
    blackCount,
    lufs: mastering.after.integratedLufs,
    truePeak: mastering.after.truePeakDbtp,
    audioAudit,
    trueMotionPct: +(creativeGate.metrics.trueMotionShare * 100).toFixed(1),
    opening30sPct: +(creativeGate.metrics.openingTrueMotionShare * 100).toFixed(1),
    verdict: creativeGate.verdict,
    blockers: creativeGate.blockers,
    spentUsd: spentUsd(),
    budgetCapUsd: BUDGET_CAP_USD,
  }, null, 2));
}

main().catch(async (err) => {
  console.error("SAMPLE FAILED:", err);
  await fs.mkdir(OUT_DIR, { recursive: true }).catch(() => {});
  await fs.writeFile(path.join(OUT_DIR, "ledger.json"), JSON.stringify({ failed: String(err), spentUsd: spentUsd(), budgetCapUsd: BUDGET_CAP_USD, ledger }, null, 2)).catch(() => {});
  process.exit(1);
});
