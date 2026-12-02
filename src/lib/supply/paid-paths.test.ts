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
//   owner_unguarded  script manual del propietario SIN fila en el ledger (decisión E de la solicitud única)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

type Proof = { file?: string; re: RegExp };
type Entry = { cls: "primitive" | "pi_ledger" | "audio_contract" | "studio_ledger" | "free_only" | "owner_unguarded"; proofs?: Proof[]; why: string };

const PAID_CALL = /\.(generateVideo|createAvatar)\(|synthesizeVoice\(|\.synth\(/;
const MARKERS = {
  elevenlabs: /api\.elevenlabs\.io\/v1\/(text-to-speech|music|sound-generation|text-to-dialogue|speech-to-speech|voices\/add)|synthesizeVoice\(|elevenLabsProvider\(/,
  heygen: /heygenAvatarProvider|getAvatarProvider\(/,
};

const REGISTRY: Record<string, Entry> = {
  // ElevenLabs
  "src/lib/ai/voice.ts": { cls: "primitive", why: "synthesizeVoice (POST text-to-speech/with-timestamps)" },
  "src/lib/providers/voice/real.ts": { cls: "pi_ledger", why: "adaptador; producción lo usa vía gatedVoiceSynthesize",
    proofs: [{ file: "src/lib/paid-calls/gated-providers.ts", re: /guardPaidCall<VoiceResult>\(/ }] },
  "src/lib/podcast/server.ts": { cls: "pi_ledger", why: "proveedores que solo usan narrate/narrate-v2 (gatedVoiceSynthesize)",
    proofs: [{ re: /narrateProduction\(/ }, { file: "src/lib/podcast/narrate.ts", re: /gatedVoiceSynthesize\(/ }, { file: "src/lib/podcast/v2/narrate-v2.ts", re: /gatedVoiceSynthesize\(/ }] },
  "src/lib/podcast/v3/adapters.ts": { cls: "studio_ledger", why: "realTts/realAvatar: el pipeline los llama solo dentro de paidOnce",
    proofs: [{ file: "src/lib/podcast/v3/pipeline.ts", re: /paidOnce\(ctx\.ledger/ }] },
  "src/lib/audio-studio/voice.ts": { cls: "audio_contract", why: "elevenLabsProvider().synth; render.ts admite cada segmento con el contrato de Audio",
    proofs: [{ file: "src/lib/audio-studio/render.ts", re: /assertAudioSegmentSupplyAdmission\(/ }, { file: "src/lib/audio-studio/paid-supply-port.ts", re: /pi_reserve_audio_supply/ }] },
  "scripts/audio-studio/ab-v4-turbo.ts": { cls: "owner_unguarded", why: "A/B manual del propietario (AB_CONFIRMAR_USD), sin fila PI" },
  "scripts/elevenlabs-ab-test.ts": { cls: "owner_unguarded", why: "A/B manual del propietario" },
  "scripts/generate-music-library.ts": { cls: "owner_unguarded", why: "biblioteca musical manual del propietario" },
  "scripts/voice-comparison.ts": { cls: "owner_unguarded", why: "comparación de voces manual del propietario" },
  // HeyGen
  "src/lib/providers/avatar/heygen.ts": { cls: "primitive", why: "generateVideo (POST /v3/videos) y createAvatar (POST /v3/assets)" },
  "src/lib/providers/avatar/index.ts": { cls: "primitive", why: "selector de proveedor de avatar" },
  "src/app/dashboard/new/actions.ts": { cls: "pi_ledger", why: "createAvatar vía ledgerGuardedCreateAvatar; voz vía gatedVoiceSynthesize",
    proofs: [{ re: /ledgerGuardedCreateAvatar\(/ }, { file: "src/lib/video/avatar/create-avatar-ledger.ts", re: /guardPaidCall<ProviderAvatar>\(/ }] },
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
  const found = FILES.filter((f) => { const s = readFileSync(f, "utf8"); return MARKERS.elevenlabs.test(s) || MARKERS.heygen.test(s); }).sort();
  const unknown = found.filter((f) => !REGISTRY[f]);
  assert.deepEqual(unknown, [], `camino de pago sin clasificar: ${unknown.join(", ")} — añádelo a REGISTRY con su guarda`);
  const stale = Object.keys(REGISTRY).filter((f) => !found.includes(f));
  assert.deepEqual(stale, [], `entradas que ya no tocan un primitivo de pago (actualiza REGISTRY): ${stale.join(", ")}`);
});

test("cada camino de producción demuestra su guarda en el código", () => {
  for (const [file, e] of Object.entries(REGISTRY)) {
    if (e.cls === "primitive" || e.cls === "owner_unguarded") continue;
    if (e.cls === "free_only") {
      assert.doesNotMatch(readFileSync(file, "utf8"), PAID_CALL, `${file} se declaró gratuito pero contiene una llamada de pago`);
      continue;
    }
    assert.ok(e.proofs?.length, `${file}: falta la prueba de su guarda`);
    for (const p of e.proofs!) assert.match(readFileSync(p.file ?? file, "utf8"), p.re, `${file}: guarda ${p.re} no encontrada en ${p.file ?? file}`);
  }
});

test("los únicos pagos sin fila en el ledger son scripts manuales del propietario (decisión E), nunca código de producción", () => {
  const unguarded = Object.entries(REGISTRY).filter(([, e]) => e.cls === "owner_unguarded").map(([f]) => f);
  assert.ok(unguarded.every((f) => f.startsWith("scripts/")), "ningún archivo de src/ puede pagar sin guarda");
  assert.deepEqual(unguarded.sort(), ["scripts/audio-studio/ab-v4-turbo.ts", "scripts/elevenlabs-ab-test.ts", "scripts/generate-music-library.ts", "scripts/voice-comparison.ts"]);
});

test("Podcast 3.0: el pipeline paga solo dentro de paidOnce y, al fallar, deja inciertas las reservas sin liquidar", () => {
  const pipeline = readFileSync("src/lib/podcast/v3/pipeline.ts", "utf8");
  assert.match(pipeline, /markUndeliveredUncertain\(ctx\.ledger, ctx\.episode\)/);
  assert.doesNotMatch(pipeline, /releaseUndelivered/);
  const cost = readFileSync("src/lib/podcast/v3/cost.ts", "utf8");
  assert.match(cost, /state: "uncertain", actual_usd: null/);
});
