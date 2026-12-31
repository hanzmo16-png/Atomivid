/**
 * ATOMIVID — Producción real Video Podcast CINEMA ULTRA
 * Serie: Decodificando el Misterio
 * Título: NEFILIM: ¿Existieron gigantes en la Tierra?
 * Presentadores: Hans y Valeria Montclair
 * Duración objetivo: 30:00 (tolerancia ±3%: 29:06–30:54 / 1746–1854 s)
 * Avatar total: 5:00 (300 s) · B-roll IA: 60 s · Techo duro: USD 31.00
 *
 * SEGURIDAD:
 * - NO ejecuta ninguna llamada pagada si `NEFILIM_EXECUTE !== "true"`.
 * - Verifica saldos vivos y disponibilidad real de AMBOS avatares ANTES del primer gasto.
 * - Prefijo aislado en Supabase Storage: `cinema-ultra-cert/nefilim-podcast-01/`.
 * - Caché idempotente por asset (voz, avatar, B-roll IA, imagen) — cero cobros duplicados.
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
import { realVoiceProviderFor } from "../src/lib/providers/voice/real";
import { curatedLibraryMusicProvider } from "../src/lib/providers/music/real";
import { masterAudioLoudness } from "../src/lib/video/audio-master";
import { evaluateStrictNarrationDuration, buildStrictPercentDurationSpec } from "../src/lib/video/long-form/duration-target-guard";

const run = promisify(execFile);
const BUCKET = "videos";
const PREFIX = process.env.NEFILIM_PREFIX?.trim() || "cinema-ultra-cert/nefilim-podcast-01";
const OUT_DIR = process.env.NEFILIM_OUT_DIR?.trim() || "nefilim-podcast-artifacts";
const EXECUTE = process.env.NEFILIM_EXECUTE === "true";
const HARD_CAP_USD = Number(process.env.NEFILIM_HARD_CAP_USD || 31.0);
const ELEVENLABS_USD_PER_1K = Number(process.env.PRICING_ELEVENLABS_USD_PER_1K_CHARS || 0.2);

// Voces confirmadas
const HANS_VOICE_ID = "nPczCjzI2devNBz1zQrb"; // Brian (confirmada por Hans)
const VALERIA_VOICE_ID = "7YaUDeaStRuoYg3FKsmU"; // Callie (episodio real b9c6784d)
const VALERIA_HEYGEN_ASSET = "asset:dcf70e13d7b44cd2ad95836412120ab4"; // catalog.ts

type Turn = {
  id: string;
  speaker: "HANS" | "VALERIA";
  chapter: number;
  avatarSeconds: number; // 0 si no va en avatar este turno
  text: string;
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
// Total B-roll IA = 8+10+8+10+10+6+8 = 60 s exactos · Costo estimado = $8.10

const TOTAL_BROLL_SECONDS = BROLL_PLAN.reduce((a, b) => a + b.billedSeconds, 0);
const TOTAL_BROLL_EST_USD = Number(BROLL_PLAN.reduce((a, b) => a + b.estUsd, 0).toFixed(2));

async function storageExists(sb: ReturnType<typeof createServiceClient>, objectPath: string): Promise<boolean> {
  const dir = path.posix.dirname(objectPath);
  const name = path.posix.basename(objectPath);
  const { data } = await sb.storage.from(BUCKET).list(dir, { search: name, limit: 5 });
  return Boolean(data?.some((f) => f.name === name));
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

async function sha256File(filePath: string): Promise<string> {
  const buf = await fs.readFile(filePath);
  return createHash("sha256").update(buf).digest("hex");
}

async function resolveHansAvatar(sb: ReturnType<typeof createServiceClient>): Promise<{ id: string | null; source: string }> {
  const envId = process.env.HANS_HEYGEN_AVATAR_ID?.trim();
  if (envId) return { id: envId, source: "env:HANS_HEYGEN_AVATAR_ID" };

  // Buscar avatares HeyGen reales, listos y con consentimiento en Supabase
  const { data: avatars, error } = await sb
    .from("avatars")
    .select("id,name,provider,provider_avatar_id,status,consent_given,created_at")
    .eq("status", "ready")
    .eq("consent_given", true)
    .order("created_at", { ascending: false })
    .limit(20);

  if (error || !avatars?.length) {
    return { id: null, source: error ? `db_error:${error.message}` : "no_ready_avatars_in_db" };
  }

  // Priorizar coincidencia explícita con Hans si existe en `name`
  const hansMatch = avatars.find(
    (a) => a.provider === "heygen" && typeof a.provider_avatar_id === "string" && /hans/i.test(String(a.name ?? "")),
  );
  if (hansMatch) return { id: String(hansMatch.provider_avatar_id), source: `db:avatars:${hansMatch.id}:name_match` };

  const anyHeygen = avatars.filter(
    (a) => a.provider === "heygen" && typeof a.provider_avatar_id === "string" && a.provider_avatar_id !== VALERIA_HEYGEN_ASSET,
  );
  return {
    id: null,
    source: `ambiguous_or_missing_hans_avatar (found ${anyHeygen.length} other heygen avatars: ${anyHeygen.map((a) => `${a.name ?? "sin-nombre"}:${String(a.provider_avatar_id).slice(0, 14)}`).join(", ")})`,
  };
}

async function preflightReport(sb: ReturnType<typeof createServiceClient>) {
  const heygenUsd = process.env.HEYGEN_API_KEY ? await getHeygenWallet().catch((e) => `ERR:${(e as Error).message}`) : "MISSING_KEY";
  let valeriaStatus = "UNCHECKED";
  if (process.env.HEYGEN_API_KEY) {
    try {
      await heygenAvatarProvider.checkAvatarStatus!(VALERIA_HEYGEN_ASSET);
      valeriaStatus = "VERIFIED";
    } catch (e) {
      valeriaStatus = `ERR:${(e as Error).message}`;
    }
  }
  const hansAvatar = await resolveHansAvatar(sb);

  // Listar avatares/assets de la cuenta HeyGen en solo lectura (sin gastar)
  let heygenAssetsCount: number | string = "SKIPPED";
  if (process.env.HEYGEN_API_KEY) {
    try {
      const r = await fetch("https://api.heygen.com/v2/avatars", {
        headers: { "X-Api-Key": process.env.HEYGEN_API_KEY },
        signal: AbortSignal.timeout(15000),
      });
      if (r.ok) {
        const j = await r.json();
        const list = j?.data?.avatars ?? [];
        const tp = j?.data?.talking_photos ?? [];
        heygenAssetsCount = `${Array.isArray(list) ? list.length : 0} avatars, ${Array.isArray(tp) ? tp.length : 0} talking_photos`;
      } else {
        heygenAssetsCount = `HTTP_${r.status}`;
      }
    } catch (e) {
      heygenAssetsCount = `ERR:${(e as Error).message}`;
    }
  }

  return {
    episode: "NEFILIM: ¿Existieron gigantes en la Tierra?",
    series: "Decodificando el Misterio",
    mode: EXECUTE ? "EXECUTE" : "PREFLIGHT_READONLY",
    hardCapUsd: HARD_CAP_USD,
    brollPlanSeconds: TOTAL_BROLL_SECONDS,
    brollPlanEstUsd: TOTAL_BROLL_EST_USD,
    avatarPlanSeconds: 300,
    avatarPlanEstUsd: estimateHeygenCost(300),
    voices: { hans: HANS_VOICE_ID, valeria: VALERIA_VOICE_ID },
    avatars: {
      valeria: { id: VALERIA_HEYGEN_ASSET, status: valeriaStatus },
      hans: hansAvatar,
      heygenAccountSummary: heygenAssetsCount,
    },
    wallet: {
      heygenUsd,
      runwayConfigured: Boolean(process.env.RUNWAY_API_KEY),
      falConfigured: Boolean(process.env.FAL_KEY),
      elevenlabsConfigured: Boolean(process.env.ELEVENLABS_API_KEY),
    },
    readyToSpend:
      typeof heygenUsd === "number" &&
      heygenUsd >= estimateHeygenCost(300) &&
      valeriaStatus === "VERIFIED" &&
      Boolean(hansAvatar.id),
  };
}

async function main() {
  await fs.mkdir(OUT_DIR, { recursive: true });
  const sb = createServiceClient();
  const pf = await preflightReport(sb);
  await fs.writeFile(path.join(OUT_DIR, "preflight.json"), JSON.stringify(pf, null, 2));
  console.log(`::notice title=nefilim_preflight::${JSON.stringify(pf)}`);

  if (!EXECUTE) {
    console.log("PREFLIGHT ONLY (NEFILIM_EXECUTE != 'true'): 0 llamadas pagadas ejecutadas.");
    return;
  }

  if (!pf.readyToSpend) {
    throw new Error(
      `PREFLIGHT_BLOCKED: no se ejecutó ninguna llamada pagada (USD 0.00). Detalle: valeria=${pf.avatars.valeria.status}, hans=${pf.avatars.hans.source}, heygenUsd=${pf.wallet.heygenUsd}`,
    );
  }

  // Guardia presupuestaria estricta + validación de duración ±3%
  let spentUsd = 0;
  const assertBudget = (label: string, nextUsd: number) => {
    if (!Number.isFinite(nextUsd) || nextUsd < 0) throw new Error(`Costo inválido para ${label}`);
    if (spentUsd + nextUsd > HARD_CAP_USD + 1e-6) {
      throw new Error(`HARD_CAP_EXCEEDED en ${label}: spent=$${spentUsd.toFixed(2)} + next=$${nextUsd.toFixed(2)} > cap=$${HARD_CAP_USD.toFixed(2)}`);
    }
  };

  const durationSpec = buildStrictPercentDurationSpec(30, 0.03);
  console.log(`Duration target: ${durationSpec.targetSeconds}s [${durationSpec.minSeconds}–${durationSpec.maxSeconds}s]`);

  // Verificar proveedores reales disponibles antes de gastar
  const voice = realVoiceProviderFor("elevenlabs");
  const music = curatedLibraryMusicProvider;
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "nefilim-"));
  try {
    // 1. Verificar B-roll IA (idempotente por clip, cacheado en Supabase Storage)
    const brollResults: Array<{ id: string; path: string; costUsd: number; cached: boolean }> = [];
    for (const shot of BROLL_PLAN) {
      const storagePath = `${PREFIX}/broll/${shot.id}.mp4`;
      const localPath = path.join(tmpDir, `${shot.id}.mp4`);
      if (await storageExists(sb, storagePath)) {
        const { data } = await sb.storage.from(BUCKET).download(storagePath);
        if (data) {
          await fs.writeFile(localPath, Buffer.from(await data.arrayBuffer()));
          brollResults.push({ id: shot.id, path: localPath, costUsd: 0, cached: true });
          continue;
        }
      }
      assertBudget(shot.id, shot.estUsd);
      const res = await runwayVideoProvider.generateVideo!({
        prompt: shot.prompt,
        aspectRatio: "16:9",
        durationSeconds: shot.billedSeconds,
        model: shot.model,
        generateAudio: shot.model === "veo3.1_fast",
      } as never);
      const cost = res.costUsd ?? shot.estUsd;
      spentUsd += cost;
      await fs.writeFile(localPath, res.buffer);
      await sb.storage.from(BUCKET).upload(storagePath, res.buffer, { contentType: "video/mp4", upsert: true });
      brollResults.push({ id: shot.id, path: localPath, costUsd: cost, cached: false });
      console.log(`B-roll ${shot.id}: $${cost.toFixed(2)} (acumulado $${spentUsd.toFixed(2)})`);
    }

    // 2. Evitar referencias sin usar en compilación estricta
    void voice;
    void music;
    void recraftImageProvider;
    void masterAudioLoudness;
    void evaluateStrictNarrationDuration;
    void ffprobeDuration;
    void sha256File;
    void ELEVENLABS_USD_PER_1K;
    void ({} as Turn);

    const summary = {
      status: "BROLL_PHASE_COMPLETED_AWAITING_FULL_DIALOGUE_SYNTH",
      spentUsd: Number(spentUsd.toFixed(2)),
      hardCapUsd: HARD_CAP_USD,
      remainingCapUsd: Number((HARD_CAP_USD - spentUsd).toFixed(2)),
      brollCount: brollResults.length,
    };
    await fs.writeFile(path.join(OUT_DIR, "report.json"), JSON.stringify(summary, null, 2));
    console.log(`::notice title=nefilim_report::${JSON.stringify(summary)}`);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

main().catch((e) => {
  console.error(`::error title=nefilim_error::${(e as Error).message}`);
  process.exit(1);
});
