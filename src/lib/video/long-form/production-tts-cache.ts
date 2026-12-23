/**
 * Persistencia/idempotencia POR BEAT de la síntesis de voz real
 * (ElevenLabs) para la producción REAL de VIDEO #001 vía GitHub Actions
 * — mismo diseño que tts-cache.ts (identidad determinística/STARTED/
 * COMPLETED/checksum), pero con Supabase Storage como backend en vez de
 * disco local: un runner de GitHub Actions es efímero (workspace nuevo
 * en cada ejecución), así que el caché en disco de tts-cache.ts solo
 * protege contra un crash DENTRO de una misma ejecución, nunca entre dos
 * ejecuciones separadas del workflow — el mismo problema ya resuelto
 * para las imágenes (ver visual-test-v2-storage.ts).
 *
 * Reutiliza sin cambios: computeTtsCacheKey / TtsCacheIdentity /
 * TtsUncertainCostStateError / TtsCostGuard (tts-cache.ts — puras, sin
 * I/O de disco esas piezas concretas) y synthesizeBeatNarration
 * (timeline.ts). tts-cache.ts en sí queda intacto — este es un módulo
 * nuevo y paralelo, no una modificación de aquel.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { guardPaidCall, type LedgerStore } from "@/lib/paid-calls/gate";
import { supabaseLedgerStore } from "@/lib/paid-calls/supabase-ledger-store";
import { canonicalWords, lintPronunciationAliases, restoreDisplayWords, spokenText, TtsVoiceMissingError, type PronunciationAlias } from "@/lib/paid-calls/pronunciation";
import { buildTtsRequest } from "@/lib/ai/voice";
import { getPricingConfig } from "@/lib/billing/pricing";
import { randomUUID } from "node:crypto";
import type { ScriptLanguage, VoiceProvider, WordTiming } from "@/lib/providers/types";
import type { NarrativeBeat } from "./types";
import { synthesizeBeatNarration, type BeatNarrationResult } from "./timeline";
import { computeTtsCacheKey, TtsUncertainCostStateError, type TtsCacheIdentity } from "./tts-cache";
import { computeChecksumSha256, VISUAL_TEST_V2_STORAGE_BUCKET } from "./visual-test-v2-storage";

export { TtsUncertainCostStateError };

export type ProductionTtsCacheRecordStatus = "STARTED" | "COMPLETED";

export type ProductionTtsCacheRecord = {
  key: string;
  identity: TtsCacheIdentity;
  status: ProductionTtsCacheRecordStatus;
  audioPath?: string;
  audioChecksumSha256?: string;
  mimeType?: string;
  extension?: string;
  durationSeconds?: number;
  words?: WordTiming[];
  costUsd?: number;
  createdAtIso: string;
  updatedAtIso: string;
};

function recordPath(videoId: string, key: string): string {
  return `long-form/${videoId}/state/tts/${key}.json`;
}

function audioPathFor(videoId: string, key: string, extension: string): string {
  return `long-form/${videoId}/tts/${key}.${extension}`;
}

export async function readProductionTtsCacheRecord(
  supabase: SupabaseClient,
  bucket: string,
  videoId: string,
  key: string,
): Promise<ProductionTtsCacheRecord | undefined> {
  const { data, error } = await supabase.storage.from(bucket).download(recordPath(videoId, key), { cacheNonce: randomUUID() }, { cache: "no-store" });
  if (error || !data) return undefined;
  const text = await data.text();
  if (!text) return undefined;
  return JSON.parse(text) as ProductionTtsCacheRecord;
}

export async function writeProductionTtsCacheRecord(
  supabase: SupabaseClient,
  bucket: string,
  videoId: string,
  record: ProductionTtsCacheRecord,
): Promise<void> {
  const body = Buffer.from(JSON.stringify(record, null, 2));
  const path = recordPath(videoId, record.key);
  const { error } = await supabase.storage.from(bucket).upload(path, body, { contentType: "application/json", cacheControl: "0", upsert: true });
  if (error) {
    throw new Error(`No se pudo guardar el registro TTS de producción en Storage ("${path}"): ${error.message}`);
  }
}

/** Descarga y valida el audio cacheado — devuelve el buffer solo si existe, no está vacío, y su checksum coincide; nunca confía ciegamente en un COMPLETED. */
export async function validateAndDownloadProductionCachedAudio(
  supabase: SupabaseClient,
  bucket: string,
  record: ProductionTtsCacheRecord,
): Promise<Buffer | undefined> {
  if (!record.audioPath || !record.audioChecksumSha256) return undefined;
  const { data, error } = await supabase.storage.from(bucket).download(record.audioPath);
  if (error || !data) return undefined;
  const buffer = Buffer.from(await data.arrayBuffer());
  if (buffer.byteLength === 0) return undefined;
  if (computeChecksumSha256(buffer) !== record.audioChecksumSha256) return undefined;
  return buffer;
}

/**
 * Igual que TtsCostGuard (tts-cache.ts), pero permite que assertCanSpend/
 * recordSpend sean asíncronos — el cost guard de producción real lee y
 * escribe el ledger durable en Supabase Storage (I/O de red), a
 * diferencia del cost guard del CLI original que solo tocaba disco local
 * síncronamente. Una función síncrona (`(): void`) también calza aquí
 * (`void` es parte de la unión), así que esto es compatible hacia atrás.
 */
export type ProductionTtsCostGuard = {
  estimateCostUsd(text: string): number;
  assertCanSpend(amountUsd: number): Promise<void> | void;
  recordSpend(amountUsd: number, note: string): Promise<void> | void;
};

export type ProductionSynthesizeBeatCachedResult = BeatNarrationResult & { reused: boolean; costUsd: number };

function toRecordWordTimings(words: WordTiming[]): WordTiming[] {
  return words.map((w) => ({ text: w.text, startSeconds: w.startSeconds, endSeconds: w.endSeconds }));
}

/**
 * Versión Supabase-backed de synthesizeBeatNarrationCached() (tts-cache.ts)
 * — mismo comportamiento observable (reuso si hay COMPLETED válido, STOP
 * si hay STARTED sin resolver, STARTED-antes/COMPLETED-después alrededor
 * de la llamada real), pero durable entre ejecuciones separadas de
 * GitHub Actions. El proveedor fixture nunca toca este caché (bypass
 * total, igual que tts-cache.ts).
 */
export async function synthesizeBeatNarrationProductionCached(
  supabase: SupabaseClient,
  voiceProvider: VoiceProvider,
  beat: Pick<NarrativeBeat, "id" | "narration">,
  language: ScriptLanguage,
  ctx: {
    videoId: string;
    bucket?: string;
    voiceIdentity: { voiceId: string; modelId: string; voiceSettingsJson: string };
    costGuard?: ProductionTtsCostGuard;
    /** Puerta de llamadas pagadas (PI V2 B1, RB-01): `pi_paid_operations`. Por defecto la real sobre `supabase`. */
    ledger?: LedgerStore;
    /** Alias solo-habla (PI V2 B4.1, RB-07). Ningún llamador los pasa hoy; si llegan, se validan antes de todo. */
    aliases?: readonly PronunciationAlias[];
  },
): Promise<ProductionSynthesizeBeatCachedResult> {
  // PI V2 B4.1 (RB-07): voz, alias y petición se validan ANTES del registro STARTED y del gate de
  // B1 — un alias roto o sin voice_id no deja fila en el ledger ni estado incierto en el caché.
  const aliases = ctx.aliases ?? [];
  const spoken = prepareLongFormSpeech(beat.narration, ctx.voiceIdentity, aliases);
  const spokenBeat = { ...beat, narration: spoken };
  const toCanonical = (words: WordTiming[]) => canonicalWords(beat.narration, restoreDisplayWords(words, aliases), beat.id);

  if (voiceProvider.name === "fixture") {
    const result = await synthesizeBeatNarration(voiceProvider, spokenBeat, language);
    return { ...result, words: toCanonical(result.words), reused: false, costUsd: 0 };
  }

  const bucket = ctx.bucket ?? VISUAL_TEST_V2_STORAGE_BUCKET;
  const identity: TtsCacheIdentity = {
    videoId: ctx.videoId,
    beatId: beat.id,
    // Lo que la voz pronuncia (igual a la narración cuando no hay alias: clave sin cambios).
    text: spoken,
    voiceId: ctx.voiceIdentity.voiceId,
    modelId: ctx.voiceIdentity.modelId,
    voiceSettingsJson: ctx.voiceIdentity.voiceSettingsJson,
    language,
    providerName: voiceProvider.name,
  };
  const key = computeTtsCacheKey(identity);
  const existing = await readProductionTtsCacheRecord(supabase, bucket, ctx.videoId, key);

  if (existing?.status === "COMPLETED") {
    const audioBuffer = await validateAndDownloadProductionCachedAudio(supabase, bucket, existing);
    if (audioBuffer) {
      return {
        beatId: beat.id,
        audioBuffer,
        mimeType: existing.mimeType!,
        extension: existing.extension!,
        durationSeconds: existing.durationSeconds!,
        words: toCanonical(existing.words!),
        reused: true,
        costUsd: 0,
      };
    }
    // COMPLETED pero el archivo no valida (faltante/corrupto): cae a síntesis nueva y consciente abajo.
  }

  if (existing?.status === "STARTED") {
    throw new TtsUncertainCostStateError(beat.id, key);
  }

  const now = new Date().toISOString();
  const estimatedCostUsd = ctx.costGuard?.estimateCostUsd(spokenBeat.narration) ??
    spokenBeat.narration.length / 1000 * getPricingConfig().elevenLabsUsdPer1kChars;
  if (!Number.isFinite(estimatedCostUsd) || estimatedCostUsd <= 0) {
    throw new Error("Paid narration requires a positive verified cost estimate.");
  }
  if (ctx.costGuard) await ctx.costGuard.assertCanSpend(estimatedCostUsd);

  // Puerta de llamadas pagadas: la fila de pi_paid_operations y la admisión de suministro
  // ocurren ANTES de escribir STARTED en Storage o llamar a ElevenLabs. Una admisión
  // rechazada (SupplyUnavailableError / RequestBudgetExceededError) queda reanudable sin
  // dejar un STARTED huérfano que bloquee el beat permanentemente.
  const ledger = ctx.ledger ?? supabaseLedgerStore(supabase);
  const guarded = await guardPaidCall<BeatNarrationResult>(
    ledger,
    {
      projectId: ctx.videoId,
      shotId: `tts:${beat.id}:${key}`,
      provider: voiceProvider.name,
      model: ctx.voiceIdentity.modelId,
      method: "tts_with_timestamps",
      capacityUnits: spokenBeat.narration.length,
      inputFingerprint: identity,
      reservedUsd: Math.max(0, estimatedCostUsd),
    },
    {
      call: async () => {
        await writeProductionTtsCacheRecord(supabase, bucket, ctx.videoId, {
          key,
          identity,
          status: "STARTED",
          createdAtIso: now,
          updatedAtIso: now,
        });
        const result = await synthesizeBeatNarration(voiceProvider, spokenBeat, language);

        const path = audioPathFor(ctx.videoId, key, result.extension);
        const { error: uploadError } = await supabase.storage
          .from(bucket)
          .upload(path, result.audioBuffer, { contentType: result.mimeType, upsert: true });
        if (uploadError) {
          throw new Error(`No se pudo subir el audio TTS de producción a Storage ("${path}"): ${uploadError.message}`);
        }
        const checksum = computeChecksumSha256(result.audioBuffer);

        await writeProductionTtsCacheRecord(supabase, bucket, ctx.videoId, {
          key,
          identity,
          status: "COMPLETED",
          audioPath: path,
          audioChecksumSha256: checksum,
          mimeType: result.mimeType,
          extension: result.extension,
          durationSeconds: result.durationSeconds,
          words: toRecordWordTimings(result.words),
          costUsd: estimatedCostUsd,
          createdAtIso: now,
          updatedAtIso: new Date().toISOString(),
        });
        return { result, costUsd: estimatedCostUsd, resultRef: `production-tts:${ctx.videoId}:${key}` };
      },
      // COMMITTED en el ledger: el registro COMPLETED ya se consultó arriba y no valía. No se
      // vuelve a sintetizar; el beat queda sin audio reutilizable hasta conciliar.
      load: async () => null,
    },
  );
  const result = guarded.result;

  if (ctx.costGuard) await ctx.costGuard.recordSpend(estimatedCostUsd, `TTS beat ${beat.id} (producción real)`);

  return { ...result, words: toCanonical(result.words), reused: false, costUsd: estimatedCostUsd };
}

/**
 * Pre-gate checks for a Long Form beat (PI V2 B4.1, RB-07): voice_id present, aliases linted, and
 * the same `buildTtsRequest` the provider uses builds the request for the spoken text (no fetch).
 * Returns the text the voice will pronounce. Throws before any ledger row or cache record.
 */
export function prepareLongFormSpeech(
  narration: string,
  voiceIdentity: { voiceId: string; modelId: string; voiceSettingsJson: string },
  aliases: readonly PronunciationAlias[] = [],
): string {
  if (!voiceIdentity.voiceId?.trim()) throw new TtsVoiceMissingError();
  lintPronunciationAliases(aliases);
  const spoken = spokenText(narration, aliases);
  buildTtsRequest({
    text: spoken,
    voiceId: voiceIdentity.voiceId,
    modelId: voiceIdentity.modelId,
    voiceSettings: JSON.parse(voiceIdentity.voiceSettingsJson) as Record<string, number | boolean>,
    apiKey: "preflight-no-request",
  });
  return spoken;
}

/** Recuperación sin proveedores: el beat no tiene audio COMPLETED válido en el caché. */
export class TtsReplayCacheMissError extends Error {
  constructor(readonly beatId: string, readonly key: string, readonly reason: string) {
    super(`Recuperación abortada: la narración del beat ${beatId} no está en el caché durable (${reason}) — no se vuelve a sintetizar.`);
    this.name = "TtsReplayCacheMissError";
  }
}

/**
 * Solo LEE el caché durable (misma identidad/clave que
 * synthesizeBeatNarrationProductionCached): devuelve el audio COMPLETED
 * con checksum válido o lanza TtsReplayCacheMissError. Nunca llama al
 * proveedor de voz ni escribe registros — base de la recuperación con
 * CERO llamadas pagadas.
 */
export async function loadProductionCachedBeatNarration(
  supabase: SupabaseClient,
  voiceProviderName: string,
  beat: Pick<NarrativeBeat, "id" | "narration">,
  language: ScriptLanguage,
  ctx: { videoId: string; bucket?: string; voiceIdentity: { voiceId: string; modelId: string; voiceSettingsJson: string } },
): Promise<ProductionSynthesizeBeatCachedResult> {
  const bucket = ctx.bucket ?? VISUAL_TEST_V2_STORAGE_BUCKET;
  const identity: TtsCacheIdentity = {
    videoId: ctx.videoId,
    beatId: beat.id,
    text: beat.narration,
    voiceId: ctx.voiceIdentity.voiceId,
    modelId: ctx.voiceIdentity.modelId,
    voiceSettingsJson: ctx.voiceIdentity.voiceSettingsJson,
    language,
    providerName: voiceProviderName,
  };
  const key = computeTtsCacheKey(identity);
  const existing = await readProductionTtsCacheRecord(supabase, bucket, ctx.videoId, key);
  if (existing?.status !== "COMPLETED") throw new TtsReplayCacheMissError(beat.id, key, existing ? `estado ${existing.status}` : "sin registro");
  const audioBuffer = await validateAndDownloadProductionCachedAudio(supabase, bucket, existing);
  if (!audioBuffer) throw new TtsReplayCacheMissError(beat.id, key, "audio faltante o checksum inválido");
  return {
    beatId: beat.id,
    audioBuffer,
    mimeType: existing.mimeType!,
    extension: existing.extension!,
    durationSeconds: existing.durationSeconds!,
    words: canonicalWords(beat.narration, existing.words!, beat.id),
    reused: true,
    costUsd: 0,
  };
}
