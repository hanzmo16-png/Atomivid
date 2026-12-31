/**
 * ATOMIVID — Producción real Video Podcast CINEMA ULTRA (end-to-end)
 * Serie: Decodificando el Misterio
 * Título: NEFILIM: ¿Existieron gigantes en la Tierra?
 * Presentadores: Hans (Brian) y Valeria Montclair (Callie)
 * Duración objetivo: 30:00 (tolerancia ±3%: 29:06–30:54 / 1746–1854 s)
 * Avatar total: ~5:00 (300 s) · B-roll IA: 60 s · Techo duro: USD 31.00
 *
 * SEGURIDAD:
 * - NO ejecuta ninguna llamada pagada si `NEFILIM_EXECUTE !== "true"`.
 * - Verifica saldos vivos y ambos avatares reales ANTES del primer gasto.
 * - Caché idempotente por asset en Supabase Storage (`cinema-ultra-cert/nefilim-podcast-01/`).
 * - Comprueba `spentUsd + nextCostUsd <= HARD_CAP_USD` ANTES de cada llamada pagada.
 * - Respeta Stripe Live OFF y Corrector 2.0 HOLD.
 */
import "dotenv/config";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import ffprobeInstaller from "@ffprobe-installer/ffprobe";
import { createServiceClient } from "../src/lib/supabase/service";
import { heygenAvatarProvider, estimateHeygenCost, getHeygenWallet } from "../src/lib/providers/avatar/heygen";
import { runwayVideoProvider } from "../src/lib/providers/video-gen/runway";
import { recraftImageProvider } from "../src/lib/providers/image/recraft";
import { synthesizeVoice } from "../src/lib/ai/voice";
import { curatedLibraryMusicProvider } from "../src/lib/providers/music/real";
import { masterAudioLoudness } from "../src/lib/video/audio-master";
import { buildStrictPercentDurationSpec } from "../src/lib/video/long-form/duration-target-guard";

const run = promisify(execFile);
const BUCKET = "videos";
const PREFIX = process.env.NEFILIM_PREFIX?.trim() || "cinema-ultra-cert/nefilim-podcast-01";
const OUT_DIR = process.env.NEFILIM_OUT_DIR?.trim() || "nefilim-podcast-artifacts";
const EXECUTE = process.env.NEFILIM_EXECUTE === "true";
const HARD_CAP_USD = Number(process.env.NEFILIM_HARD_CAP_USD || 31.0);
const ELEVENLABS_USD_PER_1K = Number(process.env.PRICING_ELEVENLABS_USD_PER_1K_CHARS || 0.2);

const HANS_VOICE_ID = "nPczCjzI2devNBz1zQrb"; // Brian
const VALERIA_VOICE_ID = "7YaUDeaStRuoYg3FKsmU"; // Callie (episodio b9c6784d)
const VALERIA_HEYGEN_ASSET = "asset:dcf70e13d7b44cd2ad95836412120ab4";

type Turn = {
  id: string;
  speaker: "HANS" | "VALERIA";
  chapter: number;
  text: string;
};

type ScriptJson = {
  title: string;
  subtitle: string;
  turns: Turn[];
};

type BrollShot = {
  id: string;
  chapter: number;
  model: "veo3.1_fast" | "gen4.5";
  billedSeconds: number;
  estUsd: number;
  prompt: string;
};

const BROLL_PLAN: BrollShot[] = [
  { id: "broll-01-hermon", chapter: 0, model: "veo3.1_fast", billedSeconds: 8, estUsd: 1.2,
    prompt: "Cinematic aerial shot of Mount Hermon peak above golden storm clouds at twilight, distant colossal shadowy winged silhouettes descending through volumetric light beams, realistic atmospheric mist, 35mm film, slow dramatic camera push, no text" },
  { id: "broll-02-canaan", chapter: 1, model: "gen4.5", billedSeconds: 10, estUsd: 1.2,
    prompt: "Ancient desert scouts standing on a rugged ridge overlooking a vast Bronze Age Canaan valley at sunrise, wind blowing linen cloaks, dust motes in amber sunlight, epic wide cinema lens, natural motion, no text" },
  { id: "broll-03-oath", chapter: 2, model: "veo3.1_fast", billedSeconds: 8, estUsd: 1.2,
    prompt: "Dramatic night scene atop snow-dusted ancient stone mountain, distant thunder and lightning illuminating towering mysterious robed figures standing in a circle, swirling fog, photorealistic epic cinema, no text" },
  { id: "broll-04-forge", chapter: 3, model: "gen4.5", billedSeconds: 10, estUsd: 1.2,
    prompt: "Close-up cinematic motion inside a primitive stone cave forge, glowing molten bronze sword blade struck on a dark anvil, slow motion amber sparks rising into smoky air, moody chiaroscuro lighting, no text" },
  { id: "broll-05-pillars", chapter: 4, model: "gen4.5", billedSeconds: 10, estUsd: 1.2,
    prompt: "Backlit monumental human silhouette walking slowly between towering weathered sandstone temple columns at sunset, dramatic scale, dust drifting through sunbeams, slow dolly shot, photorealistic cinema, no text" },
  { id: "broll-06-deluge", chapter: 6, model: "veo3.1_fast", billedSeconds: 6, estUsd: 0.9,
    prompt: "Massive dark ocean storm waves crashing over ancient carved stone terraces under heavy slate clouds, cinematic spray and wind, dramatic epic scale, realistic water physics, no text" },
  { id: "broll-07-qumran", chapter: 7, model: "veo3.1_fast", billedSeconds: 8, estUsd: 1.2,
    prompt: "Warm flashlight beam illuminating weathered hands carefully unrolling an ancient Aramaic parchment scroll inside a dusty limestone desert cave, fine particles floating in air, shallow depth of field, photorealistic, no text" },
];

const STILL_PROMPTS: Array<{ id: string; prompt: string }> = [
  { id: "img-01", prompt: "Dramatic ancient Near Eastern temple ruins above misty mountains at twilight, torches glowing, 16:9 photorealistic documentary cinema, no text" },
  { id: "img-02", prompt: "Illuminated ancient Hebrew parchment scroll on a dark cedar wooden table with warm candlelight, macro documentary photography, no text" },
  { id: "img-03", prompt: "Panoramic view of Judean desert cliffs and ancient limestone caves at golden hour, dramatic shadows, photorealistic, no text" },
  { id: "img-04", prompt: "Ancient Ethiopian Ge'ez manuscript pages inside a stone monastery bathed in shafts of sunlight, photorealistic, no text" },
  { id: "img-05", prompt: "Storm clouds gathering over snow-capped Mount Hermon ridge at dusk, epic cinematic landscape, no text" },
  { id: "img-06", prompt: "Bronze Age archaeological excavation trench in the Levant with stone walls and pottery fragments, morning light, photorealistic, no text" },
  { id: "img-07", prompt: "Monumental black basalt megalithic dolmen in the Golan Heights under dramatic overcast sky, documentary photography, no text" },
  { id: "img-08", prompt: "Ancient Bronze Age bronze armor and spearhead resting on weathered stone beside an oil lamp, moody cinematic lighting, no text" },
  { id: "img-09", prompt: "Epic ancient Mesopotamian ziggurat silhouette rising through desert dust at sunset, photorealistic historical reconstruction, no text" },
  { id: "img-10", prompt: "Classical Greek marble temple ruins overlooking a stormy Aegean sea at dusk, dramatic volumetric light, photorealistic, no text" },
  { id: "img-11", prompt: "Dramatic Norwegian fjord wrapped in low swirling mist beneath jagged dark peaks, Nordic mythic atmosphere, photorealistic, no text" },
  { id: "img-12", prompt: "Ancient Mesoamerican stepped stone pyramid emerging from misty sunrise jungle canopy, aerial documentary photography, no text" },
  { id: "img-13", prompt: "Fossilized giant prehistoric mammoth femur bone carefully studied in a softly lit natural history museum lab, photorealistic, no text" },
  { id: "img-14", prompt: "Vintage darkroom desk with magnifying glass, sepia archival photographs and notebooks under warm tungsten lamp, photorealistic, no text" },
  { id: "img-15", prompt: "Modern genetics research screen showing glowing DNA double helix in a dark quiet scientific laboratory, atmospheric blue-gold lighting, no text" },
  { id: "img-16", prompt: "Deep starry Milky Way night sky above solitary desert mountains and ancient standing stones, serene cosmic ending, photorealistic, no text" },
];

async function storageReadBuffer(sb: ReturnType<typeof createServiceClient>, objectPath: string): Promise<Buffer | null> {
  const { data, error } = await sb.storage.from(BUCKET).download(objectPath);
  if (error || !data) return null;
  return Buffer.from(await data.arrayBuffer());
}

async function storageWrite(sb: ReturnType<typeof createServiceClient>, objectPath: string, body: Buffer | string, contentType: string): Promise<void> {
  const { error } = await sb.storage.from(BUCKET).upload(objectPath, body, { contentType, upsert: true });
  if (error) throw new Error(`Storage upload failed (${objectPath}): ${error.message}`);
}

async function ffprobeDuration(filePath: string): Promise<number> {
  const { stdout } = await run(ffprobeInstaller.path, [
    "-v", "error", "-show_entries", "format=duration",
    "-of", "default=noprint_wrappers=1:nokey=1", filePath,
  ]);
  const d = Number(stdout.trim());
  if (!Number.isFinite(d) || d <= 0) throw new Error(`Duración inválida para ${filePath}`);
  return d;
}

function fmtSrtTime(sec: number): string {
  const ms = Math.max(0, Math.round(sec * 1000));
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  const r = ms % 1000;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(r).padStart(3, "0")}`;
}

function buildSrtFromSegments(segs: Array<{ start: number; end: number; speaker: string; text: string }>): string {
  const cues: string[] = [];
  let idx = 1;
  for (const seg of segs) {
    const words = `${seg.speaker === "HANS" ? "Hans: " : "Valeria: "}${seg.text}`.split(/\s+/).filter(Boolean);
    const chunkSize = 11;
    const chunks: string[] = [];
    for (let i = 0; i < words.length; i += chunkSize) chunks.push(words.slice(i, i + chunkSize).join(" "));
    const span = Math.max(0.2, seg.end - seg.start);
    const step = span / Math.max(1, chunks.length);
    for (let i = 0; i < chunks.length; i++) {
      const a = seg.start + i * step;
      const b = seg.start + (i + 1) * step;
      cues.push(`${idx++}\n${fmtSrtTime(a)} --> ${fmtSrtTime(b)}\n${chunks[i]}\n`);
    }
  }
  return cues.join("\n");
}

async function resolveHansAvatar(sb: ReturnType<typeof createServiceClient>): Promise<{ id: string | null; source: string }> {
  const envId = process.env.HANS_HEYGEN_AVATAR_ID?.trim();
  if (envId) return { id: envId, source: "env:HANS_HEYGEN_AVATAR_ID" };
  const { data: avatars, error } = await sb
    .from("avatars")
    .select("id,name,provider,provider_avatar_id,status,consent_given,created_at")
    .eq("status", "ready")
    .eq("consent_given", true)
    .order("created_at", { ascending: false })
    .limit(20);
  if (error || !avatars?.length) return { id: null, source: error ? `db_error:${error.message}` : "no_ready_avatars_in_db" };
  const hansMatch = avatars.find((a) => a.provider === "heygen" && typeof a.provider_avatar_id === "string" && /hans/i.test(String(a.name ?? "")));
  if (hansMatch) return { id: String(hansMatch.provider_avatar_id), source: `db:avatars:${hansMatch.id}:name_match` };
  return { id: null, source: "missing_hans_avatar" };
}

async function generateScriptWithGemini(targetWords = 4150): Promise<ScriptJson> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) throw new Error("GEMINI_API_KEY faltante");
  const prompt = `Escribe el guion COMPLETO de un episodio de 30 minutos del video podcast en español latino "Decodificando el Misterio".
Título: "NEFILIM: ¿Existieron gigantes en la Tierra?"
Subtítulo: "El Libro de Enoc, los ángeles caídos y el misterio de una raza olvidada."
Presentadores (conversación natural, dinámica, intrigante, NO académica ni monólogos largos):
- HANS: conduce la investigación, preguntas provocadoras, misterio y tensión narrativa.
- VALERIA: contrapuntos históricos, arqueológicos, filológicos y científicos; cuestiona sin matar el asombro.

Cubre en orden los 13 bloques (chapter 0 a 12):
0. Gancho + introducción sobre la línea más inquietante del Génesis.
1. Génesis 6:1-4 y Números 13:33 (raíz hebrea n-f-l, Septuaginta "gigantes", contexto de los espías).
2. El Libro de Enoc (1 Enoc) y el juramento de los 200 Vigilantes en el monte Hermón.
3. Semjaza, Azazel y el conocimiento prohibido (metalurgia, armas, astrología, paralelo con Prometeo).
4. La supuesta descendencia celestial-humana (lectura angelical, línea de Set, reyes divinizados como Gilgamesh).
5. Goliat (2,06 m en 4QSamª/LXX vs 2,90 m en Masorético), anaquitas, refaítas y Og rey de Basán (sarcófago/basalto).
6. El diluvio universal y los gigantes en 1 Enoc (espíritus errantes, Atrahasis, Utnapishtim).
7. Manuscritos del mar Muerto y el Libro de los Gigantes (4Q203, 4Q530, 4Q531, Ohya, Hahya, Mahway, Gilgamesh).
8. Gigantes en Grecia (Titanes/Gigantes), Escandinavia (Jötnar/Ymir) y Mesoamérica (Quinametzin/Teotihuacán) + fósiles de megafauna.
9. Arqueología real, gigantismo humano (Robert Wadlow 2,72 m, Roma, Sanajt) y ley cuadrático-cúbica.
10. Fotografías fraudulentas y evidencias manipuladas (concurso Worth1000 de 2002).
11. Hipótesis especulativas: hibridación genética y visitantes extraterrestres (contraste con ADN secuenciado moderno).
12. Reflexión final: ¿memorias antiguas transformadas en mitología? Cierre cinematográfico.

REQUISITOS ESTRICTOS:
- Longitud TOTAL de todo el texto hablado: entre ${targetWords} y ${targetWords + 300} palabras (OBLIGATORIO para durar 30 minutos reales a 140 palabras/min).
- Entre 64 y 80 turnos alternando HANS y VALERIA (~55-75 palabras por turno).
- Sin acotaciones escénicas, sin corchetes [HECHO], sin asteriscos, sin emojis: SOLO texto hablado natural para TTS.
- Distingue naturalmente hechos documentados, tradiciones religiosas, hipótesis y recreaciones imaginarias dentro del propio diálogo.

Devuelve EXCLUSIVAMENTE un objeto JSON válido con esta estructura exacta:
{"title":"NEFILIM: ¿Existieron gigantes en la Tierra?","subtitle":"El Libro de Enoc, los ángeles caídos y el misterio de una raza olvidada.","turns":[{"id":"t01","speaker":"HANS","chapter":0,"text":"..."}]}`;

  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${apiKey}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { responseMimeType: "application/json", temperature: 0.85, maxOutputTokens: 16384 },
    }),
    signal: AbortSignal.timeout(180000),
  });
  if (!r.ok) throw new Error(`Gemini HTTP ${r.status}`);
  const j = await r.json();
  const raw = j?.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
  const parsed = JSON.parse(raw) as ScriptJson;
  if (!Array.isArray(parsed?.turns) || parsed.turns.length < 30) throw new Error("Guion Gemini incompleto");
  return parsed;
}

async function main() {
  await fs.mkdir(OUT_DIR, { recursive: true });
  const sb = createServiceClient();
  const heygenUsd = process.env.HEYGEN_API_KEY ? await getHeygenWallet() : 0;
  await heygenAvatarProvider.checkAvatarStatus!(VALERIA_HEYGEN_ASSET);
  const hansAvatar = await resolveHansAvatar(sb);

  const preflight = {
    episode: "NEFILIM: ¿Existieron gigantes en la Tierra?",
    mode: EXECUTE ? "EXECUTE" : "PREFLIGHT_READONLY",
    hardCapUsd: HARD_CAP_USD,
    heygenUsd,
    valeriaAvatar: VALERIA_HEYGEN_ASSET,
    hansAvatar,
    voices: { hans: HANS_VOICE_ID, valeria: VALERIA_VOICE_ID },
    brollSeconds: 60,
    avatarTargetSeconds: 300,
    readyToSpend: heygenUsd >= estimateHeygenCost(300) && Boolean(hansAvatar.id),
  };
  await fs.writeFile(path.join(OUT_DIR, "preflight.json"), JSON.stringify(preflight, null, 2));
  console.log(`::notice title=nefilim_preflight::${JSON.stringify(preflight)}`);

  if (!EXECUTE) return;
  if (!preflight.readyToSpend || !hansAvatar.id) throw new Error("PREFLIGHT_BLOCKED");

  const ledger = { scriptUsd: 0, voiceUsd: 0, brollUsd: 0, avatarUsd: 0, imagesUsd: 0, totalUsd: 0 };
  const addCost = (field: "scriptUsd" | "voiceUsd" | "brollUsd" | "avatarUsd" | "imagesUsd", usd: number) => {
    ledger[field] = Number((ledger[field] + usd).toFixed(4));
    ledger.totalUsd = Number((ledger.scriptUsd + ledger.voiceUsd + ledger.brollUsd + ledger.avatarUsd + ledger.imagesUsd).toFixed(4));
  };
  const checkCap = (nextUsd: number, label: string) => {
    if (ledger.totalUsd + nextUsd > HARD_CAP_USD + 1e-6) {
      throw new Error(`HARD_CAP_EXCEEDED en ${label}: $${ledger.totalUsd.toFixed(2)} + $${nextUsd.toFixed(2)} > $${HARD_CAP_USD.toFixed(2)}`);
    }
  };

  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "nefilim-full-"));
  try {
    // 1. Guion conversacional 30 min (idempotente)
    let script: ScriptJson;
    const cachedScript = await storageReadBuffer(sb, `${PREFIX}/script.json`);
    if (cachedScript) {
      script = JSON.parse(cachedScript.toString("utf8"));
      console.log(`[1/6] Script cargado de caché: ${script.turns.length} turnos`);
    } else {
      checkCap(0.25, "script-gemini");
      console.log("[1/6] Generando guion conversacional de 30 min con Gemini...");
      script = await generateScriptWithGemini(4200);
      addCost("scriptUsd", 0.15);
      await storageWrite(sb, `${PREFIX}/script.json`, JSON.stringify(script, null, 2), "application/json");
    }
    const wordCount = script.turns.reduce((n, t) => n + t.text.split(/\s+/).filter(Boolean).length, 0);
    console.log(`Script: ${script.turns.length} turnos, ${wordCount} palabras`);

    // 2. Voz turno por turno (Hans = Brian, Valeria = Callie) + SRT exacto
    const turnAudio: Array<{ turn: Turn; localMp3: string; startSec: number; endSec: number; durSec: number }> = [];
    let cursorSec = 0;
    for (let i = 0; i < script.turns.length; i++) {
      const turn = script.turns[i];
      const mp3Key = `${PREFIX}/tts/${turn.id}.mp3`;
      const localMp3 = path.join(tmp, `${turn.id}.mp3`);
      let buf = await storageReadBuffer(sb, mp3Key);
      if (!buf) {
        const estUsd = Math.max(0.005, (turn.text.length / 1000) * ELEVENLABS_USD_PER_1K);
        checkCap(estUsd, `tts-${turn.id}`);
        const voiceId = turn.speaker === "HANS" ? HANS_VOICE_ID : VALERIA_VOICE_ID;
        const res = await synthesizeVoice(turn.text, "es", undefined, voiceId);
        buf = res.audioBuffer;
        addCost("voiceUsd", estUsd);
        await storageWrite(sb, mp3Key, buf, "audio/mpeg");
      }
      await fs.writeFile(localMp3, buf);
      const durSec = await ffprobeDuration(localMp3);
      turnAudio.push({ turn, localMp3, startSec: cursorSec, endSec: cursorSec + durSec, durSec });
      cursorSec += durSec;
      if ((i + 1) % 10 === 0 || i + 1 === script.turns.length) {
        console.log(`[2/6] TTS ${i + 1}/${script.turns.length} (${(cursorSec / 60).toFixed(2)} min, $${ledger.totalUsd.toFixed(2)})`);
      }
    }

    const totalAudioSec = cursorSec;
    const durationSpec = buildStrictPercentDurationSpec(30, 0.03);
    console.log(`Audio total: ${totalAudioSec.toFixed(1)}s (${(totalAudioSec / 60).toFixed(2)} min) | Rango ±3%: [${durationSpec.minSeconds}–${durationSpec.maxSeconds}s]`);

    const srt = buildSrtFromSegments(turnAudio.map((a) => ({ start: a.startSec, end: a.endSec, speaker: a.turn.speaker, text: a.turn.text })));
    await fs.writeFile(path.join(OUT_DIR, "subtitles.srt"), srt, "utf8");
    await storageWrite(sb, `${PREFIX}/subtitles.srt`, srt, "text/plain; charset=utf-8");

    // Concatenar narración completa a WAV 48kHz
    const audioList = path.join(tmp, "audio-list.txt");
    await fs.writeFile(audioList, turnAudio.map((a) => `file '${a.localMp3}'`).join("\n"));
    const voiceWav = path.join(tmp, "voice-full.wav");
    await run("ffmpeg", ["-y", "-f", "concat", "-safe", "0", "-i", audioList, "-ar", "48000", "-ac", "2", voiceWav]);

    // 3. B-roll IA exacto (60 s: 30 s Veo 3.1 Fast + 30 s Runway Gen-4.5)
    const brollFiles: Array<{ id: string; localPath: string; durSec: number; chapter: number }> = [];
    for (const shot of BROLL_PLAN) {
      const clipKey = `${PREFIX}/broll/${shot.id}.mp4`;
      const localPath = path.join(tmp, `${shot.id}.mp4`);
      let buf = await storageReadBuffer(sb, clipKey);
      if (!buf) {
        checkCap(shot.estUsd, `broll-${shot.id}`);
        console.log(`[3/6] B-roll ${shot.id} (${shot.model} ${shot.billedSeconds}s, ~$${shot.estUsd.toFixed(2)})...`);
        const asset = await runwayVideoProvider.generateVideo({
          prompt: shot.prompt,
          aspectRatio: "16:9",
          durationSeconds: shot.billedSeconds,
          model: shot.model,
          generateAudio: shot.model === "veo3.1_fast",
        } as never);
        buf = asset.buffer;
        addCost("brollUsd", asset.costUsd ?? shot.estUsd);
        await storageWrite(sb, clipKey, buf, "video/mp4");
      }
      await fs.writeFile(localPath, buf);
      brollFiles.push({ id: shot.id, localPath, durSec: await ffprobeDuration(localPath), chapter: shot.chapter });
    }

    // 4. Avatar HeyGen (~5:00 exactos = ~150 s Hans + ~150 s Valeria, repartidos por el episodio)
    const selectedAvatarTurns = new Set<string>();
    let hansAvatarSec = 0;
    let valeriaAvatarSec = 0;
    for (const a of turnAudio) {
      if (a.turn.speaker === "HANS" && hansAvatarSec < 145) {
        selectedAvatarTurns.add(a.turn.id);
        hansAvatarSec += a.durSec;
      } else if (a.turn.speaker === "VALERIA" && valeriaAvatarSec < 145) {
        selectedAvatarTurns.add(a.turn.id);
        valeriaAvatarSec += a.durSec;
      }
      if (hansAvatarSec >= 145 && valeriaAvatarSec >= 145) break;
    }

    const avatarMap = new Map<string, string>();
    let avatarTotalSec = 0;
    for (const a of turnAudio) {
      if (!selectedAvatarTurns.has(a.turn.id)) continue;
      const key = `${PREFIX}/avatar/${a.turn.id}.mp4`;
      const localMp4 = path.join(tmp, `av-${a.turn.id}.mp4`);
      let buf = await storageReadBuffer(sb, key);
      if (!buf) {
        const est = estimateHeygenCost(a.durSec);
        checkCap(est, `avatar-${a.turn.id}`);
        // Convertir turno a WAV y subir temporalmente con URL firmada
        const wavPath = path.join(tmp, `av-${a.turn.id}.wav`);
        await run("ffmpeg", ["-y", "-i", a.localMp3, "-ar", "48000", "-ac", "1", wavPath]);
        const wavKey = `${PREFIX}/avatar-audio/${a.turn.id}.wav`;
        await storageWrite(sb, wavKey, await fs.readFile(wavPath), "audio/wav");
        const { data: signed } = await sb.storage.from(BUCKET).createSignedUrl(wavKey, 3600);
        if (!signed?.signedUrl) throw new Error(`No signedUrl for ${wavKey}`);
        const avatarId = a.turn.speaker === "HANS" ? hansAvatar.id! : VALERIA_HEYGEN_ASSET;
        console.log(`[4/6] Avatar ${a.turn.id} (${a.turn.speaker}, ${a.durSec.toFixed(1)}s, ~$${est.toFixed(2)})...`);
        const res = await heygenAvatarProvider.generateVideo({
          providerAvatarId: avatarId,
          script: "",
          audioUrl: signed.signedUrl,
          audioDurationSeconds: a.durSec,
          maxCostUsd: est + 0.5,
        });
        buf = res.buffer;
        addCost("avatarUsd", res.costUsd ?? est);
        await storageWrite(sb, key, buf, "video/mp4");
      }
      await fs.writeFile(localMp4, buf);
      avatarMap.set(a.turn.id, localMp4);
      avatarTotalSec += a.durSec;
    }
    console.log(`Avatares listos: ${avatarMap.size} clips, ${avatarTotalSec.toFixed(1)}s (${(avatarTotalSec / 60).toFixed(2)} min), $${ledger.avatarUsd.toFixed(2)}`);

    // 5. Imágenes Recraft V4 cinematográficas (16:9, $0.04 c/u)
    const stillPaths: string[] = [];
    for (const st of STILL_PROMPTS) {
      const key = `${PREFIX}/img/${st.id}.png`;
      const localImg = path.join(tmp, `${st.id}.png`);
      let buf = await storageReadBuffer(sb, key);
      if (!buf) {
        checkCap(0.05, `img-${st.id}`);
        const asset = await recraftImageProvider.generateImage!({
          prompt: st.prompt,
          aspectRatio: "16:9",
          disableRetries: true,
          maxCostUsd: 0.06,
        } as never);
        buf = asset.buffer;
        addCost("imagesUsd", asset.costUsd ?? 0.04);
        await storageWrite(sb, key, buf, "image/png");
      }
      await fs.writeFile(localImg, buf);
      stillPaths.push(localImg);
    }

    // 6. Mezcla de audio (música curada + narración masterizada -16 LUFS) y composición 1080p
    const musicAssets = await curatedLibraryMusicProvider.list?.() ?? [];
    let finalAudio = voiceWav;
    if (musicAssets.length > 0) {
      const bedPath = path.join(tmp, "music-bed.mp3");
      const first = musicAssets[0] as { path?: string; url?: string };
      if (first.url) {
        const mr = await fetch(first.url, { signal: AbortSignal.timeout(30000) });
        if (mr.ok) {
          await fs.writeFile(bedPath, Buffer.from(await mr.arrayBuffer()));
          const mixedWav = path.join(tmp, "mixed.wav");
          await run("ffmpeg", [
            "-y", "-i", voiceWav, "-stream_loop", "-1", "-i", bedPath,
            "-filter_complex", "[1:a]volume=0.10[m];[0:a][m]amix=inputs=2:duration=first:normalize=0[a]",
            "-map", "[a]", "-ar", "48000", "-ac", "2", mixedWav,
          ]);
          finalAudio = mixedWav;
        }
      }
    }
    const masteredWav = path.join(tmp, "mastered.wav");
    const masterCheck = await masterAudioLoudness(finalAudio, masteredWav, { targetLufs: -16, truePeakDbtp: -1.5 });
    void masterCheck;

    // Construir segmentos visuales cubriendo 100% de la duración de cada turno
    const visualSegs: string[] = [];
    let brollIdx = 0;
    let stillIdx = 0;
    for (let i = 0; i < turnAudio.length; i++) {
      const a = turnAudio[i];
      const segMp4 = path.join(tmp, `vseg-${String(i).padStart(3, "0")}.mp4`);
      const avFile = avatarMap.get(a.turn.id);
      if (avFile) {
        await run("ffmpeg", [
          "-y", "-i", avFile, "-t", a.durSec.toFixed(3),
          "-vf", "scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,fps=30,format=yuv420p",
          "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "24", segMp4,
        ]);
      } else if (brollIdx < brollFiles.length && a.turn.chapter >= brollFiles[brollIdx].chapter) {
        const br = brollFiles[brollIdx++];
        const useDur = Math.min(a.durSec, br.durSec);
        await run("ffmpeg", [
          "-y", "-i", br.localPath, "-t", useDur.toFixed(3),
          "-vf", "scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,fps=30,format=yuv420p",
          "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "24", segMp4,
        ]);
        if (a.durSec > useDur + 0.3) {
          const rest = a.durSec - useDur;
          const img = stillPaths[stillIdx++ % stillPaths.length];
          const restMp4 = path.join(tmp, `vseg-${String(i).padStart(3, "0")}-r.mp4`);
          await run("ffmpeg", [
            "-y", "-loop", "1", "-i", img, "-t", rest.toFixed(3),
            "-vf", "scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,fps=30,format=yuv420p",
            "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "24", restMp4,
          ]);
          visualSegs.push(segMp4, restMp4);
          continue;
        }
      } else {
        const img = stillPaths[stillIdx++ % stillPaths.length];
        await run("ffmpeg", [
          "-y", "-loop", "1", "-i", img, "-t", a.durSec.toFixed(3),
          "-vf", "scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,fps=30,format=yuv420p",
          "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "24", segMp4,
        ]);
      }
      visualSegs.push(segMp4);
    }

    const vList = path.join(tmp, "video-list.txt");
    await fs.writeFile(vList, visualSegs.map((f) => `file '${f}'`).join("\n"));
    const finalMp4 = path.join(OUT_DIR, "nefilim-final.mp4");
    await run("ffmpeg", [
      "-y", "-f", "concat", "-safe", "0", "-i", vList, "-i", masteredWav,
      "-c:v", "copy", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", "-shortest", finalMp4,
    ]);

    const stat = await fs.stat(finalMp4);
    const finalDur = await ffprobeDuration(finalMp4);
    const sha256 = createHash("sha256").update(await fs.readFile(finalMp4)).digest("hex");

    if (stat.size > 1000 * 1024 * 1024) throw new Error(`MP4 supera límite Supabase 1 GiB (${stat.size} B)`);

    await storageWrite(sb, `${PREFIX}/final.mp4`, await fs.readFile(finalMp4), "video/mp4");
    const { data: signedMp4 } = await sb.storage.from(BUCKET).createSignedUrl(`${PREFIX}/final.mp4`, 7 * 86400);
    const { data: signedSrt } = await sb.storage.from(BUCKET).createSignedUrl(`${PREFIX}/subtitles.srt`, 7 * 86400);

    const audit = {
      episode: "NEFILIM: ¿Existieron gigantes en la Tierra?",
      series: "Decodificando el Misterio",
      format: "Video Podcast Cinema Ultra 16:9 1080p",
      durationSeconds: Number(finalDur.toFixed(2)),
      durationMinutes: Number((finalDur / 60).toFixed(2)),
      within3PctTolerance: finalDur >= durationSpec.minSeconds && finalDur <= durationSpec.maxSeconds,
      toleranceWindowSec: [durationSpec.minSeconds, durationSpec.maxSeconds],
      sizeBytes: stat.size,
      sizeMiB: Number((stat.size / 1024 / 1024).toFixed(2)),
      sha256,
      wordCount,
      turnCount: script.turns.length,
      avatarClips: avatarMap.size,
      avatarSeconds: Number(avatarTotalSec.toFixed(1)),
      brollClips: brollFiles.length,
      brollSeconds: 60,
      stillImages: stillPaths.length,
      ledger,
      hardCapUsd: HARD_CAP_USD,
      remainingBudgetUsd: Number((HARD_CAP_USD - ledger.totalUsd).toFixed(2)),
      storagePrefix: PREFIX,
      privateSignedMp4Url: signedMp4?.signedUrl ?? null,
      privateSignedSrtUrl: signedSrt?.signedUrl ?? null,
    };
    await fs.writeFile(path.join(OUT_DIR, "audit.json"), JSON.stringify(audit, null, 2));
    await storageWrite(sb, `${PREFIX}/audit.json`, JSON.stringify(audit, null, 2), "application/json");
    console.log(`::notice title=nefilim_audit::${JSON.stringify({ ...audit, privateSignedMp4Url: "[REDACTED_IN_LOG]", privateSignedSrtUrl: "[REDACTED_IN_LOG]" })}`);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}

main().catch((e) => {
  console.error(`::error title=nefilim_error::${(e as Error).message}`);
  process.exit(1);
});
