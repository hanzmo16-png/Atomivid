// Decisión D (2-dic-2026): enumeración de TODOS los puntos del código que pueden pagar a ElevenLabs o HeyGen, con la
// guarda financiera que reserva ANTES de la llamada. Es la prueba que ledger-coverage.ts exige para pasar un
// proveedor de «gap» a «covered». Si aparece un archivo nuevo que toca un primitivo de pago, esta prueba falla hasta
// que alguien lo clasifique aquí (y demuestre su guarda), así que ningún camino de pago entra sin revisión.
//
// Clases:
//   primitive        define la llamada de pago (solo debe usarse a través de una guarda)
//   pi_ledger        guardPaidCall / pi_submit_with_supply (+ reserva de trabajo en run-job)
//   audio_contract   contrato de Audio (pi_reserve_audio_supply)
//   studio_ledger    Podcast 3.0: paidOnce → podcast_studio_operations bajo los topes compartidos
//   free_only        importa el módulo pero solo usa funciones gratuitas (estado, webhooks, nombres)
//   fixture_only     solo usa el proveedor de voz de prueba (espeak/fixture), nunca uno real
//   owner_unguarded  script manual del propietario SIN fila en el ledger (decisión E de la solicitud única)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

type Proof = { file?: string; re: RegExp };
type Entry = { cls: "primitive" | "pi_ledger" | "audio_contract" | "studio_ledger" | "free_only" | "fixture_only" | "owner_unguarded"; proofs?: Proof[]; why: string };

/** Sin comentarios: una prueba o una marca no puede cumplirse con texto comentado (revisión independiente). Respeta
 * las URL («https://») al quitar comentarios de línea. */
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
const read = (f: string) => code(readFileSync(f, "utf8"));
const PAID_CALL = /(?<!\.)\.(generateVideo|createAvatar|synthesize|synth|render)\(|synthesizeVoice\(|synthesizeBeatNarration(Cached)?\(/; // «...render(» es un spread, no un método
const MARKERS = {
  elevenlabs: /api\.elevenlabs\.io\/v1\/(text-to-speech|music|sound-generation|text-to-dialogue|speech-to-speech|voices\/add)|synthesizeVoice\(|elevenLabsProvider\(|getVoiceProvider\(|realVoiceProvider|synthesizeBeatNarration(Cached)?\(|\.synthesize\(/,
  heygen: /heygenAvatarProvider|getAvatarProvider\(/,
};

const REGISTRY: Record<string, Entry> = {
  // ── ElevenLabs: primitivos
  "src/lib/ai/voice.ts": { cls: "primitive", why: "synthesizeVoice (POST text-to-speech/with-timestamps)" },
  "src/lib/providers/voice/index.ts": { cls: "primitive", why: "getVoiceProvider: selector del proveedor de voz real" },
  "src/lib/video/long-form/timeline.ts": { cls: "primitive", why: "synthesizeBeatNarration con el proveedor que recibe; su sintetizador por defecto no tiene guarda" },
  "src/lib/video/long-form/tts-cache.ts": { cls: "primitive", why: "synthesizeBeatNarrationCached: caché en disco SIN ledger; producción usa production-tts-cache.ts" },
  "src/lib/video/long-form/mode.ts": { cls: "primitive", why: "fábrica de proveedores reales del modo «real» del vídeo largo" },
  // ── ElevenLabs: producción con guarda
  "src/lib/paid-calls/gated-providers.ts": { cls: "pi_ledger", why: "es la guarda: gatedVoiceSynthesize; la rama fixture no llama a un proveedor real",
    proofs: [{ re: /guardPaidCall<VoiceResult>\(/ }, { re: /if \(deps\.voiceProvider\.name === "fixture"\)/ }] },
  "src/lib/providers/voice/real.ts": { cls: "pi_ledger", why: "adaptador; producción lo usa vía gatedVoiceSynthesize",
    proofs: [{ file: "src/lib/paid-calls/gated-providers.ts", re: /guardPaidCall<VoiceResult>\(/ }] },
  "src/lib/video/reel-narration.ts": { cls: "pi_ledger", why: "devuelve el proveedor; generate-video.ts sintetiza solo con gatedVoiceSynthesize",
    proofs: [{ file: "src/lib/video/generate-video.ts", re: /gatedVoiceSynthesize\(/ }] },
  "src/lib/video/long-form/production-tts-cache.ts": { cls: "pi_ledger", why: "caché de producción dentro de guardPaidCall",
    proofs: [{ re: /guardPaidCall<BeatNarrationResult>\(/ }] },
  "src/lib/video/long-form/produce.ts": { cls: "pi_ledger", why: "narración solo vía la caché de producción con guarda + reserva del trabajo",
    proofs: [{ re: /synthesizeBeatNarrationProductionCached\(/ }, { file: "src/lib/video/run-job.ts", re: /reserveJobSupply\(/ }] },
  "src/lib/podcast/server.ts": { cls: "pi_ledger", why: "proveedores que solo usan narrate/narrate-v2 (gatedVoiceSynthesize)",
    proofs: [{ re: /narrateProduction\(/ }, { file: "src/lib/podcast/narrate.ts", re: /gatedVoiceSynthesize\(/ }, { file: "src/lib/podcast/v2/narrate-v2.ts", re: /gatedVoiceSynthesize\(/ }] },
  "src/lib/podcast/v3/adapters.ts": { cls: "studio_ledger", why: "realTts/realAvatar: el pipeline los llama solo dentro de paidOnce",
    proofs: [{ file: "src/lib/podcast/v3/pipeline.ts", re: /paidOnce\(ctx\.ledger/ }] },
  "src/lib/audio-studio/voice.ts": { cls: "audio_contract", why: "elevenLabsProvider().synth; render.ts admite cada segmento con el contrato de Audio",
    proofs: [{ file: "src/lib/audio-studio/render.ts", re: /assertAudioSegmentSupplyAdmission\(/ }, { file: "src/lib/audio-studio/paid-supply-port.ts", re: /pi_reserve_audio_supply/ }] },
  // ── ElevenLabs: solo nombre del proveedor o proveedor de prueba
  "src/app/api/generate/[id]/render/route.ts": { cls: "free_only", why: "getVoiceProvider().name para la demanda de suministro" },
  "src/app/api/generate/[id]/resume/route.ts": { cls: "free_only", why: "getVoiceProvider().name" },
  "src/lib/ops/provider-config.ts": { cls: "free_only", why: "getVoiceProvider().name y GET de configuración" },
  "src/lib/supply/production-check.ts": { cls: "free_only", why: "getVoiceProvider().name" },
  "src/lib/supply/queue.ts": { cls: "free_only", why: "getVoiceProvider().name para reservar el trabajo" },
  "src/lib/video/run-job.ts": { cls: "free_only", why: "getVoiceProvider().name al reservar el trabajo" },
  "src/lib/video/worker-cli.ts": { cls: "free_only", why: "getVoiceProvider().name" },
  "scripts/start-gucci-production.ts": { cls: "free_only", why: "getVoiceProvider().name" },
  "scripts/audio-pilot-offline.ts": { cls: "fixture_only", why: "fixtureVoiceProvider" },
  "src/lib/video/long-form/cinematic-simulation.ts": { cls: "fixture_only", why: "proveedor de voz fake/fixture" },
  // ── ElevenLabs: scripts manuales del propietario sin fila en el ledger (decisión E)
  "scripts/audio-studio/ab-v4-turbo.ts": { cls: "owner_unguarded", why: "A/B manual del propietario (AB_CONFIRMAR_USD), sin fila PI" },
  "scripts/elevenlabs-ab-test.ts": { cls: "owner_unguarded", why: "A/B manual del propietario" },
  "scripts/generate-music-library.ts": { cls: "owner_unguarded", why: "biblioteca musical manual del propietario" },
  "scripts/voice-comparison.ts": { cls: "owner_unguarded", why: "comparación de voces manual del propietario" },
  "scripts/produce-long-form-video.ts": { cls: "owner_unguarded", why: "modo real con tts-cache.ts (sin ledger) salvo el storyboard gobekli-tepe-001 (LONG_FORM_REAL_RUN_CONFIRM)" },
  "scripts/v6-entertainment-sample.ts": { cls: "owner_unguarded", why: "muestra manual V6 de 3 min autorizada por el propietario (realVoiceProviderFor con presupuesto acotado)" },
  "scripts/v6-fase5-produce.ts": { cls: "owner_unguarded", why: "runner manual Fase 5 de 30 min autorizado por el propietario (realVoiceProviderFor con techo USD 15)" },
  "scripts/produce-cinema-ultra-cert.ts": { cls: "owner_unguarded", why: "producción comercial autorizada CINEMA ULTRA A (YouTube 30 min, techo USD 32.04, caché idempotente por chunk/clip/imagen)" },
  "scripts/produce-extraterrestres-cert.ts": { cls: "owner_unguarded", why: "producción comercial autorizada CINEMA ULTRA Opción B (¿Y si los extraterrestres diseñaron a la humanidad?, 25 min, Brian, techo USD 26.00, caché idempotente)" },
  "scripts/produce-nefilim-podcast-cert.ts": { cls: "owner_unguarded", why: "producción autorizada por Hans: Video Podcast Cinema Ultra NEFILIM (30 min, 5 min avatar, 60 s B-roll IA, techo USD 31.00, preflight obligatorio USD 0)" },
  "scripts/produce-reel-seis-veces-cert.ts": { cls: "owner_unguarded", why: "producción autorizada por Hans (Issue #320 Fase 3): Reel Premium 60s (¿Y si la humanidad ya fue destruida seis veces?, Brian, 14 Recraft V4 + 10s Gen-4.5, sin HeyGen, techo USD 2.50)" },
  "scripts/remaster-nefilim-v3.ts": { cls: "owner_unguarded", why: "Opción C autorizada por Hans: NEFILIM V3 Épica Cinematográfica (40 imágenes + 20 s B-roll + parche marca ElevenLabs, techo incremental USD 5.10 dentro de USD 31.00)" },
  "scripts/upgrade-cinema-ultra-v2.ts": { cls: "owner_unguarded", why: "mejora comercial CINEMA ULTRA v2 autorizada (Opción 1, Pexels HD + audio Veo + 4 pistas + ampliación editorial dentro de techo USD 26.00 / USD 0.00 en Doc A)" },
  "scripts/reel-v7-cinematic.ts": { cls: "owner_unguarded", why: "piloto manual V7 Opción B autorizado por el propietario (1 sola llamada Brian con caché idempotente y techo USD 5.80)" },
  // ── HeyGen
  "src/lib/providers/avatar/heygen.ts": { cls: "primitive", why: "generateVideo (POST /v3/videos) y createAvatar (POST /v3/assets)" },
  "src/lib/providers/avatar/index.ts": { cls: "primitive", why: "selector de proveedor de avatar" },
  "src/app/dashboard/new/actions.ts": { cls: "pi_ledger", why: "createAvatar vía ledgerGuardedCreateAvatar; voz vía gatedVoiceSynthesize",
    proofs: [{ re: /ledgerGuardedCreateAvatar\(/ }, { re: /gatedVoiceSynthesize\(/ }, { file: "src/lib/video/avatar/create-avatar-ledger.ts", re: /guardPaidCall<ProviderAvatar>\(/ }] },
  "src/lib/video/avatar/pipeline.ts": { cls: "pi_ledger", why: "generateVideo/createAvatar dentro de guardPaidCall + reserva del trabajo",
    proofs: [{ re: /guardPaidCall<Awaited<ReturnType<typeof provider\.generateVideo>>>\(/ }, { file: "src/lib/video/run-job.ts", re: /reserveJobSupply\(/ }] },
  "scripts/podcast-3-0/studio-worker.ts": { cls: "studio_ledger", why: "createAvatar solo desde avatar.prepare, que el pipeline ejecuta dentro de paidOnce",
    proofs: [{ re: /prepare: preparePhoto/ }, { file: "src/lib/podcast/v3/pipeline.ts", re: /paidOnce\(ctx\.ledger/ }] },
  "src/app/api/webhooks/avatar/[provider]/route.ts": { cls: "free_only", why: "solo processWebhookPayload" },
  "scripts/diagnose-avatar-request.ts": { cls: "free_only", why: "solo checkVideoStatus/isAvailable" },
};

const SKIP_DIR = /(^|\/)(node_modules|\.next|simulator|harness|fixtures?)(\/|$)/;
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (SKIP_DIR.test(p)) continue;
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|mjs|cjs|js)$/.test(name) && !/\.test\.(ts|tsx|mjs|cjs|js)$/.test(name)) out.push(p.split(path.sep).join("/"));
  }
  return out;
}
const FILES = [...walk("src"), ...walk("scripts")];

test("todo archivo que toca un primitivo de pago de ElevenLabs o HeyGen está clasificado (ninguno nuevo sin revisión)", () => {
  const found = FILES.filter((f) => { const s = read(f); return MARKERS.elevenlabs.test(s) || MARKERS.heygen.test(s); }).sort();
  const unknown = found.filter((f) => !REGISTRY[f]);
  assert.deepEqual(unknown, [], `camino de pago sin clasificar: ${unknown.join(", ")} — añádelo a REGISTRY con su guarda`);
  const stale = Object.keys(REGISTRY).filter((f) => !found.includes(f));
  assert.deepEqual(stale, [], `entradas que ya no tocan un primitivo de pago (actualiza REGISTRY): ${stale.join(", ")}`);
});

test("cada camino de producción demuestra su guarda en el código", () => {
  for (const [file, e] of Object.entries(REGISTRY)) {
    if (e.cls === "primitive" || e.cls === "owner_unguarded") continue;
    const src = read(file);
    if (e.cls === "free_only") {
      assert.doesNotMatch(src, PAID_CALL, `${file} se declaró gratuito pero contiene una llamada de pago`);
      for (const m of src.matchAll(/getVoiceProvider\([^)]*\)(\.name)?/g)) assert.ok(m[1], `${file}: getVoiceProvider() sin .name (¿usa el proveedor real?)`);
      continue;
    }
    if (e.cls === "fixture_only") {
      assert.doesNotMatch(src, /getVoiceProvider\(|realVoiceProvider|synthesizeVoice\(|elevenLabsProvider\(/, `${file} se declaró solo-fixture`);
      continue;
    }
    assert.ok(e.proofs?.length, `${file}: falta la prueba de su guarda`);
    for (const p of e.proofs!) assert.match(read(p.file ?? file), p.re, `${file}: guarda ${p.re} no encontrada (sin comentarios) en ${p.file ?? file}`);
  }
});

test("los únicos pagos sin fila en el ledger son scripts manuales del propietario (decisión E), nunca código de producción", () => {
  const unguarded = Object.entries(REGISTRY).filter(([, e]) => e.cls === "owner_unguarded").map(([f]) => f);
  assert.ok(unguarded.every((f) => f.startsWith("scripts/")), "ningún archivo de src/ puede pagar sin guarda");
  assert.deepEqual(unguarded.sort(), ["scripts/audio-studio/ab-v4-turbo.ts", "scripts/elevenlabs-ab-test.ts", "scripts/generate-music-library.ts",
    "scripts/produce-cinema-ultra-cert.ts", "scripts/produce-extraterrestres-cert.ts", "scripts/produce-long-form-video.ts", "scripts/produce-nefilim-podcast-cert.ts", "scripts/produce-reel-seis-veces-cert.ts", "scripts/reel-v7-cinematic.ts", "scripts/remaster-nefilim-v3.ts", "scripts/upgrade-cinema-ultra-v2.ts", "scripts/v6-entertainment-sample.ts", "scripts/v6-fase5-produce.ts", "scripts/voice-comparison.ts"]);
  // La caché de disco sin ledger (tts-cache.ts) solo la usan scripts: ningún archivo de src/ llama a su función de pago.
  const direct = FILES.filter((f) => f.startsWith("src/") && f !== "src/lib/video/long-form/tts-cache.ts" && /synthesizeBeatNarrationCached\(/.test(read(f)));
  assert.deepEqual(direct, [], "código de producción usando la caché sin ledger");
});

test("Podcast 3.0: el pipeline paga solo dentro de paidOnce y, al fallar, deja inciertas las reservas sin liquidar", () => {
  const pipeline = read("src/lib/podcast/v3/pipeline.ts");
  assert.match(pipeline, /markUndeliveredUncertain\(ctx\.ledger, ctx\.episode\)/);
  assert.doesNotMatch(pipeline, /releaseUndelivered/);
  const cost = read("src/lib/podcast/v3/cost.ts");
  assert.match(cost, /state: "uncertain", actual_usd: null/);
});
