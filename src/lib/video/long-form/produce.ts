import { longFormRenderTimeout } from "./render-timeout";
import { setFootageWaitBeat } from "@/lib/ai/footage";
import { SupplyUnavailableError } from "@/lib/supply/policy";
import { gatedMusicTrack, type PaidCallDeps } from "@/lib/paid-calls/gated-providers";
import { supabaseLedgerStore } from "@/lib/paid-calls/supabase-ledger-store";
import { supabaseResultStore } from "@/lib/paid-calls/result-store";
/**
 * RC Phase 1 — versión "job real" del pipeline de Long Form, para que
 * `runRenderJob()` (src/lib/video/run-job.ts) pueda ejecutarlo exactamente
 * igual que ya ejecuta Reel (generateVideoFromScript) y Avatar
 * (generateAvatarVideo): a partir de una fila `video_requests` ya en
 * "processing", sin depender de que el navegador siga abierto (el worker
 * de GitHub Actions o el inline la disparan igual para las tres
 * modalidades, ver src/lib/worker/).
 *
 * NO sustituye a scripts/produce-long-form-video.ts (ese sigue siendo el
 * CLI para producir VIDEO #001 y correr fixtures/simulation localmente) —
 * es la ruta de PRODUCCIÓN real, sin los atajos específicos de ese CLI
 * (servidor HTTP local sobre un directorio temporal, hacks de VIDEO #001,
 * modo simulation). Reutiliza exactamente los mismos módulos ya probados:
 * mode.ts (nunca resuelve a fixture en silencio en modo real, ver
 * LongFormRealProviderMissingError), timeline.ts, cost.ts,
 * asset-resolver.ts (incluida su rama "ai_video" ya conectada, ver RC
 * Phase 1 anterior), captions.ts, audio-master.ts, render.ts.
 *
 * Durabilidad de cualquier clip de video-IA (Veo/Runway/Kling): el
 * VideoProvider real se envuelve con wrapDurableVideoProvider()
 * (ai-video-durable-provider.ts) — un retry de este mismo requestId
 * (nuevo render_attempts) nunca vuelve a pagar un shot ya generado con
 * éxito, reutiliza el registro STARTED/COMPLETED de ai-video-storage.ts.
 */
import fs from "node:fs/promises";
import path from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { buildCaptions } from "../captions";
import { buildEmphasisSet } from "../caption-emphasis";
import { LOUDNESS_TARGET } from "../audio-master";
import { masterLongFormAudio } from "./mastering";
export { LONG_FORM_TRUE_PEAK_MARGIN_DB } from "./mastering";
import { VIDEO_TAIL_SECONDS } from "../script-pacing";
import { compositionDurationSeconds } from "./composition-duration";
import { computeNarrationGaps, withClosingSilence } from "../../../../remotion/audio-mix";
import { getVideoProvider } from "@/lib/providers/video-gen";
import { getVoiceIdentity } from "@/lib/ai/voice";
import type { MusicResult, ScriptLanguage, VideoProvider } from "@/lib/providers/types";
import { resolveLongFormProviders, type LongFormProviderSet } from "./mode";
import { getRecraftImageProvider, getFluxImageProvider } from "@/lib/providers/image";
import { allocateWithImagePriority, RECRAFT_PRIORITY_VERSION } from "./image-priority";
import type { BeatType } from "./types";
import { getVoiceProvider } from "@/lib/providers/voice";
import { buildLongFormTimeline, measureAudioSeconds, type BeatSynthesizer } from "./timeline";
import { shotsForSpan } from "./shots";
import { assertOpeningValid, CoverValidationError, renderLongFormDoc, renderLongFormThumbnail, type RenderLongFormDocInput } from "./render";
import { canonicalSubtitlePath, canonicalThumbnailPath, toCoverSpec } from "./packaging";
import { youtubeMetadata, youtubeMetadataPath } from "@/lib/delivery/youtube-package";
import { probeOutput, verifyFinalMp4Soundtrack } from "./output-media";
import { MUSIC_MANIFEST } from "@/lib/providers/music/manifest";
import { signMusicLibraryUrl } from "@/lib/providers/music/storage";
import { assertNarrationCoversRequestedDuration, assertScriptCoversRequestedDuration, LongFormRenderedDurationError, renderedDurationMismatch } from "./duration-shortfall";
import { attachLongFormSubtitles } from "./subtitle-track";
import { validateEditorialSubtitlesBeforeTts } from "@/lib/subtitles/cinematic-subtitle-policy";
import { assertNotProtectedOverwrite, YOUTUBE_LONG_FORM_CINEMATIC_PREMIUM_V1 } from "@/lib/video/cinematic-quality-standard";
import { provenanceLabel } from "../../../../remotion/long-form-card-fit";
import { defaultDirections, snapSceneBoundaries } from "./montage-direction";
import { captionsWithinScenes } from "./scene-captions";
import type { LongFormShotScene } from "../../../../remotion/LongFormDoc";
import type { SceneDirection } from "../../../../remotion/long-form-direction";
import { wrapDurableVideoProvider } from "./ai-video-durable-provider";
import { emptyAiVideoLedgerState } from "./ai-video-cost-guard";
import { loadProductionCachedBeatNarration, synthesizeBeatNarrationProductionCached } from "./production-tts-cache";
import { personActionIndex, visualsForBeat } from "./visual-intents";
import { DocumentConceptTracker } from "./visual-uniqueness-guard";
import {
  allocateShotTypes,
  executionAllocation,
  getGenerativeUnitCosts,
  isLongFormAiVideoConfigured,
  limitsWithinAllocation,
  strategyLimits,
  usesAnchoredVisuals,
  usesVisualIdentity,
  type ProductionPlan,
  type ProductionPlanBeatInput,
} from "./production-plan";
import { dhash256Image, DocumentAssetRegistry, hammingHex, PERCEPTUAL_DUPLICATE_MAX_DISTANCE, type AssetIdentity } from "./asset-identity";
import { GapFillBudget, isOvalFramedImage, parseScopedGapFill, supabaseGapFillStore } from "./gap-fill";
import { assertVisualQuality, buildVisualReport, LongFormVisualQualityError, type VisualReport } from "./visual-report";
import { VerifiedAssetRegistry } from "./verified-assets";
import { MAX_TEXT_FALLBACK_RATIO, visualReleasePreflight } from "./visual-release-preflight";
import { datedEventEvidenceBlockers, LongFormDatedEventEvidenceError } from "./dated-event-preflight";
import { planMaterialPromotions, usesImpactDirection } from "./production-plan-types";
import { authorizeRequestBudget, requestSpend, storageAuthorizationStore, withRequestBudget, type AuthorizationStore, type RequestBudgetAuthorization, type RequestSpend } from "./request-budget";
import type { PilotStageEstimate } from "./pilot-budget-envelope";
import { MAX_RENDER_ATTEMPTS } from "@/lib/video/limits";
import type { ProductionTtsCostGuard as TtsCostGuard } from "./production-tts-cache";
import { LongFormMaterialPreflightTemporaryError, LongFormMaterialUnavailableError, materialAvailabilityPreflight, materialTextFallback, MAX_MATERIAL_TEXT_RATIO, type MaterialPreflight } from "./material-preflight";
import { curatedSvgGraphic } from "./premium-composition";
import type { LongFormCuratedSvgGraphic } from "../../../../remotion/LongFormDoc";
import type { ExecutableSequence } from "./sequence-intent";
import { directSequenceScenes, sequenceDirectionFindings, sequenceShotsForSpan } from "./sequence-direction";
import { directImpactScenes, hookStatus } from "./impact-direction";
import { buildDocumentaryVisualBible } from "./niche-profiles";
import os from "node:os";
import { redactSignedUrl } from "@/lib/delivery/review-stream";
import {
  DEFAULT_DOCUMENTARY_MIX_PROFILE,
  resolveMixProfile,
  type MixProfileId,
} from "./audio-engineering";
import {
  enrichManifestTrack,
  planDocumentaryMusicTimeline,
  type ExtendedMusicTrackEntry,
  type MusicTimelinePlan,
} from "./music-intelligence";
import {
  DEFAULT_AMBIENCE_TRACK_ID,
  prepareHybridMixInputs,
} from "./hybrid-audio-mix";
import {
  renderHybridTimeline,
  type HybridSegment,
  type HybridTimelineResult,
  type HybridTransitionMode,
} from "./hybrid-render";
import {
  buildDocumentarySoundCues,
  buildEntertainmentSoundScore,
  buildSoundDesignDiagnostics,
  selectEntertainmentSoundtrackPalette,
  selectNicheMusicStyle,
  type EntertainmentSfxMap,
  type EntertainmentSoundScore,
  type SoundtrackTrackInput,
} from "./sound-design";
import { ENTERTAINMENT_MODE_TARGETS, evaluateCreativeCommercialGate, resolveDocumentaryVoiceId, selectSceneEditingIntent, type CreativeCommercialGateResult } from "./entertainment-mode";
import { mitigateCameraMonotony, mitigatePostDirectionCamera } from "./cinematic-director";
import { ProductionBudget, supabaseBudgetStore, type BudgetStore } from "./production-budget";
import { getPricingConfig } from "@/lib/billing/pricing";
import { getLongFormBudget, LONG_FORM_RENDER_JOB_TIMEOUT_MIN, longFormRenderCeilingUsd } from "./cost";
import { conservativeUnits, conservativeWorstCaseUsd, loadObservedMax, productionHardCap, type ObservedMax } from "./spend-cap";
import { supabaseShotAssetStore, type ShotAssetStore } from "./durable-shot-assets";
import { createFixedProviderContext, createImageStyleContext, executeShot, isCachedAiImageStillValid, isCachedStockStillValid, type ImageStyleContext, type ShotExecution } from "./shot-executor";
import { isVisionReviewEnabled } from "./vision-asset-review";
import { createPipelineVisionReviewer, type PipelineVisionReviewer } from "./vision-curation-bridge";
import { type LongFormStage } from "./stages";
import {
  finalizeLongFormOutput,
  markOutputCostsRecorded,
  reconcileExistingOutput,
  supabaseOutputDeps,
  type LongFormOutputState,
  type OutputFinalizeDeps,
} from "./output-finalize";
import { recordVideoGeneration } from "@/lib/billing/usage";

const STORAGE_BUCKET = "videos";
// Must outlive the whole production job (shot execution + render of up to 30 min of video); see durable-shot-assets.
const ASSET_SIGNED_URL_TTL_SECONDS = 8 * 60 * 60;

/** Runs `work` while calling `beat` every `everyMs` (best effort; a failed beat never fails the work). */
export function withHeartbeat(beat: () => unknown, everyMs = 120_000) {
  return async <T>(work: () => Promise<T>): Promise<T> => {
    const timer = setInterval(() => { void Promise.resolve().then(beat).catch(() => undefined); }, everyMs);
    try { return await work(); } finally { clearInterval(timer); }
  };
}
/** Por encima de esta fracción de shots degradados a tarjeta de texto, el documental no se entrega (calidad insuficiente). */
export { MAX_TEXT_FALLBACK_RATIO };

/**
 * `units` lleva progreso REAL por unidad de trabajo dentro de la etapa:
 * narraciones sintetizadas (storyboard), escenas resueltas (assets),
 * fotogramas renderizados (rendering). Nunca inventado — ver progress.ts.
 */
export type LongFormProgressUnits = { completed: number; total: number; label: string };
type OnProgress = (stage: LongFormStage, units?: LongFormProgressUnits) => void | Promise<void>;

/** Dependencias inyectables (pruebas / inyección de fallos). En producción se omiten todas. */
export type LongFormRuntime = {
  /**
   * ADVANCE 2: presupuesto TOTAL del pedido aplicado en el ledger (request-budget.ts). Por omisión activo.
   * false solo para pruebas heredadas; `scriptScopes` inyecta el proyecto del ledger del guion (si no, se
   * busca en documentary_script_jobs por request_id).
   */
  requestBudget?: false | { scriptScopes?: string[]; store?: AuthorizationStore; contingencyPct?: number; hardMaxUsd?: number; onAuthorized?: (a: RequestBudgetAuthorization, spentBefore: RequestSpend) => void };
  /** ADVANCE 1: false desactiva el preflight de disponibilidad (solo pruebas heredadas que no lo modelan). */
  materialPreflight?: boolean;
  /** Observa el veredicto del preflight de material (diagnóstico/pruebas). */
  onMaterialPreflight?: (verdict: MaterialPreflight) => void;
  /** Pruebas: proporción de escenas de archivo cubribles con la tarjeta del pasaje (por omisión MAX_MATERIAL_TEXT_RATIO). */
  materialTextRatio?: number;
  /**
   * v4: registro de recursos verificados del SERVIDOR (ya rehidratado). Ausente = se rehidrata
   * desde `{requestId}/state/curation.json` (decisiones del curador; datos, no autoridad), o vacío.
   */
  verifiedAssets?: VerifiedAssetRegistry;
  paidCalls?: Pick<PaidCallDeps, "ledger" | "results">;
  store?: ShotAssetStore;
  budgetStore?: BudgetStore;
  /** `null` fuerza "sin proveedor de video IA"; ausente = el real (envuelto durable) solo si el plan lo permite. */
  videoProvider?: VideoProvider | null;
  synthesizeBeat?: BeatSynthesizer;
  uploadArtifact?: (objectPath: string, buffer: Buffer, contentType: string) => Promise<{ path: string; url: string }>;
  render?: (input: RenderLongFormDocInput) => Promise<string>;
  /** Render de la miniatura (por defecto renderLongFormThumbnail); inyectable en pruebas. */
  renderThumbnail?: (input: import("../../../../remotion/LongFormThumbnail").LongFormThumbnailProps) => Promise<string>;
  aiVideoEnabled?: boolean;
  recordCosts?: boolean;
  resumeBackoffMs?: number;
  /** Entrega del MP4 final (output-finalize.ts). Por defecto: Supabase + ffprobe/ffmpeg reales. */
  output?: OutputFinalizeDeps;
  /**
   * Recuperación (P0 2026-09-25): CERO llamadas a proveedores. Narración
   * solo desde el caché TTS durable y escenas solo desde registros
   * COMPLETED; cualquier faltante o desviación respecto de lo ya ejecutado
   * aborta (LongFormReplayError) antes de renderizar.
   */
  replayOnly?: boolean;
  /** Tests: highest billed cost per call, instead of reading the ledger. */
  observedUnitMax?: ObservedMax;
  /** Perfil de codificación del render (ver render.ts). */
  encoding?: RenderLongFormDocInput["encoding"];
  /** Intento (render_attempts) — solo para el estado durable de la salida. */
  attempt?: number | null;
  /**
   * Duración pedida (video_requests.duration_seconds). Ausente = la del plan confirmado. Una narración muy
   * por debajo (duration-shortfall.ts) se detiene antes de pagar y antes del render, nunca se entrega corta.
   */
  requestedDurationSeconds?: number | null;
  /** Destino del informe visual previo al render (por defecto `${requestId}/state/visual-report.json`). */
  saveVisualReport?: (report: VisualReport) => Promise<void>;
  /**
   * v5 GEOGRAPHY: lee el SVG CURADO ya persistido por el ejecutor (ruta del objeto) para revelar su trazo.
   * Ausente (producción hoy) = el esquema se muestra completo, quieto, sin revelado.
   */
  curatedSvgMarkup?: (objectPath: string) => Promise<string | null>;
  /** Inyectable en pruebas: identidad de contenido sin ffmpeg/sharp. */
  identify?: (buffer: Buffer, mediaType: "image" | "video") => Promise<Pick<AssetIdentity, "sha256" | "dhash" | "dhashUnavailable">>;
  /**
   * Hoja de sonido explícita (contrato de Work, remotion/long-form-direction.ts).
   * Si se pasa, REEMPLAZA la música de fondo única (nunca se suman: música doble).
   */
  soundCues?: RenderLongFormDocInput["soundCues"];
  /** Voz elegida y guardada en la solicitud (reel_voice_id, validada al confirmar). Nunca se sustituye en silencio. */
  voiceId?: string;
  /**
   * «Imágenes IA con Recraft» chosen for THIS documentary (stored on the request, revalidated by run-job.ts). Required
   * exactly when the confirmed plan pins image provider "recraft"; AI images then use Recraft with this style and
   * never fall back to stock, a text card or another provider (shot-executor.ts ChosenImageProviderError).
   */
  recraftStyle?: { styleId: string | null; referenceImageUrls: string[]; match: "precise" | "flexible" | null; styleNote: string | null;
    onStyleId: (styleId: string) => Promise<void>; onMissingStyleId?: "stop" | "same_references"; styleMissing?: boolean;
    onStyleMissing?: (providerJobId: string | undefined) => Promise<void> };
  /**
   * «Imágenes IA con FLUX» chosen for THIS documentary (reel_image_source = 'flux', revalidated by run-job.ts). Required
   * exactly when the confirmed plan pins image provider "flux"; AI images then use FLUX strictly (no fallback).
   */
  fluxImages?: boolean;
  /**
   * V6: revisor visual multimodal inyectable en pruebas; `null` lo desactiva.
   * Por omisión se activa SOLO en ejecución real (`!replayOnly && anchored && isVisionReviewEnabled()`).
   * Los preflights, estimaciones y auditorías de solo lectura nunca lo invocan.
   */
  visionReview?: PipelineVisionReviewer | null;
  /**
   * V6 Modo Entretenimiento & Cine (opt-in, default false):
   * - Fuerza voz por defecto Brian (`nPczCjzI2devNBz1zQrb`) sin sustitución silenciosa ni voz clonada.
   * - Protege `stock_video` frente a sobrescritura por imágenes y busca video real primero en `executeShot`.
   * - Aplica `selectSceneEditingIntent`, `buildEntertainmentSoundScore` y `evaluateCreativeCommercialGate`.
   */
  entertainmentMode?: boolean;
  /** URLs licenciadas opcionales para SFX (`riser`, `impact`, `sub_drop`, `whoosh`, `mystery_pulse`). */
  sfxUrls?: EntertainmentSfxMap;
  /** Confirma si título, miniatura y hook comparten la misma promesa narrativa (evaluado en el gate creativo). */
  titleThumbnailHookAligned?: boolean;
  /** Inyectable en pruebas: carga pistas licenciadas por ID desde el catálogo curado (`MUSIC_MANIFEST`). */
  loadMusicTrack?: (trackId: string) => Promise<MusicResult | null>;
  /**
   * Fase 7: motor híbrido FFmpeg + Remotion (7×–14× más rápido que Remotion puro).
   * Activo por defecto en producción real cuando `runtime.render` no se inyecta; `false` fuerza Remotion puro.
   */
  hybridRender?: boolean;
  /** Perfil de mezcla comercial oficial (por defecto Perfil B `equilibrado`: -21 dB bajo voz, TP <= -1.5 dBTP). */
  mixProfileId?: MixProfileId;
  /** Modo de transición para tramos FFmpeg (`fast_cut` por defecto, o `xfade_dissolve` por lotes acotados). */
  hybridTransitionMode?: HybridTransitionMode;
};

export class LongFormReplayError extends Error {
  constructor(reason: string) {
    super(`Recuperación abortada sin llamar a ningún proveedor: ${reason}`);
    this.name = "LongFormReplayError";
  }
}

export class LongFormScriptChangedError extends Error {
  constructor() {
    super("El guion cambió después de confirmar el plan de producción — no se ejecuta un plan distinto al confirmado.");
    this.name = "LongFormScriptChangedError";
  }
}

export class LongFormQualityError extends Error {
  constructor(degraded: number, total: number) {
    super(
      `Demasiadas escenas sin material real (${degraded}/${total} degradadas a tarjeta de texto) — no se entrega un documental de baja calidad. ` +
        "Los recursos ya obtenidos quedan guardados; un reintento no los vuelve a pagar.",
    );
    this.name = "LongFormQualityError";
  }
}

/**
 * Puerta FINAL de entrega: una escena con «Material pendiente» (carencia de material pertinente,
 * TRUTHFUL_ABSTENTION con gap) nunca llega a un MP4 entregable, aunque el QA cinematográfico dé PASS
 * y la proporción de tarjetas quede por debajo de MAX_TEXT_FALLBACK_RATIO. Se detiene antes del render.
 */
export class LongFormPendingMaterialError extends Error {
  /** Escenas y subtítulos que se habrían renderizado (diagnóstico/pruebas; no enumerable para no inflar los logs). */
  declare readonly prepared: { scenes: LongFormShotScene[]; captions: RenderLongFormDocInput["captions"] } | undefined;
  constructor(
    readonly pending: { sceneId: string; reason: string }[],
    prepared?: { scenes: LongFormShotScene[]; captions: RenderLongFormDocInput["captions"] },
  ) {
    super(
      `IMPEDIMENTO DE ENTREGA: ${pending.length} escena(s) quedarían con «Material pendiente» (${pending.map((s) => s.sceneId).join(", ")}). ` +
        "No se entrega un documental con marcadores internos: hace falta material real/verificado o una adaptación editorial aprobada. " +
        "El guion y los recursos ya obtenidos quedan guardados; un reintento no los vuelve a pagar.",
    );
    this.name = "LongFormPendingMaterialError";
    Object.defineProperty(this, "prepared", { value: prepared, enumerable: false });
  }
}

export { isLongFormScriptJson, type LongFormScriptBeatInput, type LongFormScriptJson } from "./script-json";
import type { LongFormScriptBeatInput } from "./script-json";

/** La voz elegida no se pudo garantizar: se detiene ANTES de cualquier narración o reserva (sin sustitución). */
export class LongFormChosenVoiceUnavailableError extends Error {
  readonly recoverable = false;
  constructor(readonly voiceId: string) {
    super(`La voz elegida para este documental (${voiceId}) no está disponible en el proveedor de narración. No se usó otra voz ni se cobró nada.`);
    this.name = "LongFormChosenVoiceUnavailableError";
  }
}

/**
 * Aplica la voz guardada en la solicitud al proveedor de narración. Real: instancia con esa voz. Inyectado (tests/banco):
 * debe declarar la misma voz. Nunca se narra con otra voz en silencio; el fixture local (sin clave) no factura.
 */
export function withChosenVoice(set: LongFormProviderSet, voiceId: string | undefined, injected: boolean): LongFormProviderSet {
  if (!voiceId) return set;
  const voiceProvider = injected ? set.voiceProvider : getVoiceProvider(voiceId);
  if (voiceProvider.name !== "fixture" && voiceProvider.voiceId !== voiceId) throw new LongFormChosenVoiceUnavailableError(voiceId);
  return { ...set, voiceProvider };
}

export async function generateLongFormVideoFromScript({
  supabase,
  requestId,
  artifactPrefix = requestId,
  topic,
  beats,
  language = "es",
  onProgress,
  providers,
  plan,
  runtime = {},
}: {
  supabase: SupabaseClient;
  requestId: string;
  artifactPrefix?: string;
  topic: string;
  beats: LongFormScriptBeatInput[];
  language?: ScriptLanguage;
  onProgress?: OnProgress;
  /** Inyección para pruebas — en producción siempre se omite (nunca fixture en silencio, ver mode.ts). */
  providers?: LongFormProviderSet;
  /** Snapshot CONFIRMADO (long_form_production_plan) — el worker ejecuta exactamente su estrategia y nunca excede su allocation. */
  plan: ProductionPlan;
  runtime?: LongFormRuntime;
}): Promise<{ videoPath: string; deviations: number; spentUsd: number; reconciled: boolean; output: LongFormOutputState | null; thumbnailPath?: string; subtitlePath?: string; creativeGate?: CreativeCommercialGateResult }> {
  const entertainmentMode = runtime.entertainmentMode === true;
  const effectiveVoiceId = entertainmentMode
    ? resolveDocumentaryVoiceId(runtime.voiceId, { forbidClonedOwnerVoice: true }).voiceId
    : runtime.voiceId;
  const voiceCharacters = beats.reduce((sum, b) => sum + b.narration.length, 0);
  if (voiceCharacters !== plan.voiceCharacters) throw new LongFormScriptChangedError();

  // Reconciliación ANTES de cualquier trabajo: si un intento anterior ya
  // entregó la salida canónica (p. ej. la subida funcionó y falló la
  // actualización de la fila), se reutiliza — 0 render, 0 proveedores.
  const paidCalls: PaidCallDeps = { ledger: runtime.paidCalls?.ledger ?? supabaseLedgerStore(supabase),
    results: runtime.paidCalls?.results ?? supabaseResultStore(supabase, STORAGE_BUCKET), requestId };
  const outputDeps = runtime.output ?? supabaseOutputDeps(supabase);
  const existingOutput = await reconcileExistingOutput(requestId, outputDeps);
  if (existingOutput) {
    return { videoPath: existingOutput.videoPath, deviations: 0, spentUsd: 0, reconciled: true, output: existingOutput.state };
  }
  const replayOnly = runtime.replayOnly === true;
  // «Termina mucho antes de lo pedido»: un guion cuya narración estimada queda por debajo del −25 % duro de la
  // duración pedida se detiene AQUÍ, antes de cualquier llamada pagada (voz, imágenes, video, render).
  const requestedDurationSeconds = runtime.requestedDurationSeconds ?? plan.requestedDurationSeconds;
  assertScriptCoversRequestedDuration(beats, requestedDurationSeconds);
  // v4: lo que el PLAN ya revela como no entregable (clasificación incierta en HERO, apertura de
  // tarjetas seguras) se detiene ANTES de cualquier llamada pagada: voz, imágenes, video o render.
  // Además, la cobertura HERO con material verificado: si las reglas existentes (3 tarjetas en los primeros
  // 30 s, proporción máxima de tarjetas) hacen el fallo inevitable, no se gasta nada.
  let verifiedAssets: VerifiedAssetRegistry | undefined;
  // v5: la intención por secuencia existe ANTES de elegir recursos; aquí se resuelve contra el registro real.
  let sequences: ExecutableSequence[] | undefined;
  if (usesVisualIdentity(plan)) {
    // Shared with the Configure page (visual-release-preflight.ts): the user sees this same verdict before starting.
    const pre = await visualReleasePreflight({ supabase, requestId, plan, beats: beats as ProductionPlanBeatInput[], topic, verifiedAssets: runtime.verifiedAssets });
    if (pre.blockers.length > 0) throw new LongFormVisualQualityError(pre.blockers);
    verifiedAssets = pre.verifiedAssets;
    sequences = pre.sequences;
  } else if (usesAnchoredVisuals(plan)) {
    // v3 (ruta por defecto): sin identidad ni pruebas verificadas, solo hay material ilustrativo. Un pasaje
    // con fecha de calendario ilustrado así se tomaría por prueba del hecho: fallo cerrado ANTES de gastar.
    const dated = datedEventEvidenceBlockers(beats);
    if (dated.length > 0) throw new LongFormDatedEventEvidenceError(dated);
  }

  const chosenRecraft = plan.providers.image === "recraft";
  // Replay-only recovery (no provider call at all) reuses stored images and needs neither the style nor FAL_KEY.
  if (!replayOnly && chosenRecraft !== Boolean(runtime.recraftStyle)) {
    throw new Error("La elección de imágenes de este documental no coincide con su plan confirmado. No se ha iniciado la generación.");
  }
  const chosenFlux = plan.providers.image === "flux";
  if (!replayOnly && chosenFlux !== Boolean(runtime.fluxImages)) {
    throw new Error("La elección de imágenes de este documental no coincide con su plan confirmado. No se ha iniciado la generación.");
  }
  const baseProviders = withChosenVoice(providers ?? resolveLongFormProviders("real"), effectiveVoiceId, Boolean(providers));
  // The plan pins Recraft or FLUX: the per-video provider replaces the environment's image provider (FAL_KEY checked
  // here, before narration or any reservation). Injected test providers must already carry that name.
  const chosenImage = chosenRecraft ? "recraft" : chosenFlux ? "flux" : null;
  const resolvedProviders: LongFormProviderSet = chosenImage && !providers && !replayOnly
    ? { ...baseProviders, imageProvider: chosenImage === "recraft" ? getRecraftImageProvider() : getFluxImageProvider() } : baseProviders;
  if (chosenImage && !replayOnly && resolvedProviders.imageProvider.name !== chosenImage) {
    throw new Error(`El plan confirmado usa imágenes de ${chosenImage === "flux" ? "FLUX" : "Recraft"}, pero el proveedor de imágenes resuelto es otro. No se ha iniciado la generación.`);
  }
  const imageStyle: ImageStyleContext | undefined = replayOnly ? undefined
    : runtime.recraftStyle ? createImageStyleContext(runtime.recraftStyle)
    : chosenFlux ? createFixedProviderContext() : undefined;
  const requireReal = !providers;
  const store = runtime.store ?? supabaseShotAssetStore(supabase, requestId, STORAGE_BUCKET);
  const allocation = executionAllocation(plan);
  const anchored0 = usesAnchoredVisuals(plan);
  // Abrir el presupuesto (gratis) ANTES de cualquier llamada pagada: si el
  // storage no responde, el trabajo falla aquí con $0 gastado.
  const units = getGenerativeUnitCosts(plan.providers.aiVideo, plan.providers.image);
  // Hard cap BEFORE any paid call: conservative prices (never below the highest
  // cost already billed for the same call) applied to the confirmed allocation.
  const conservative = conservativeUnits({ imageUsd: units.imageUsd, clipUsd: units.veoClipUsd, voiceUsdPer1kChars: getPricingConfig().elevenLabsUsdPer1kChars },
    runtime.observedUnitMax ?? (replayOnly ? {} : await loadObservedMax(supabase, plan.providers)));
  const narrationUsd = (plan.voiceCharacters / 1000) * conservative.voiceUsdPer1kChars;
  const requestMaxTotalUsd = getLongFormBudget(process.env, requestId).maxTotalUsd;
  const hardCapUsd = productionHardCap(conservativeWorstCaseUsd({ voiceCharacters: plan.voiceCharacters, allocation }, conservative), requestMaxTotalUsd);
  const budget = await ProductionBudget.open(runtime.budgetStore ?? supabaseBudgetStore(supabase, requestId, STORAGE_BUCKET), allocation,
    { capUsd: hardCapUsd, fixedUsd: narrationUsd });
  // Fail before speech/image spend if a Runway plan cannot actually animate.
  if (!replayOnly && allocation.maxAiVideoClips > 0 && plan.providers.aiVideo === "runway") {
    const candidate = runtime.videoProvider !== undefined ? runtime.videoProvider : getVideoProvider("runway");
    if (!candidate || candidate.name !== "runway" || !candidate.isAvailable() || !(runtime.aiVideoEnabled ?? isLongFormAiVideoConfigured())) {
      throw new Error("El plan confirmado requiere Runway, pero su conexión no está disponible. No se ha iniciado la generación.");
    }
  }
  // ADVANCE 1 (material-preflight.ts): disponibilidad de material ANTES de la primera llamada pagada (voz).
  // Búsquedas gratuitas en el proveedor de stock elegido, mismo criterio de elegibilidad que la selección real.
  // Carencia inevitable → USD 0 y error claro; error temporal → recuperable, USD 0. La puerta final se mantiene.
  // Escenas sin material pertinente y único cubiertas con la tarjeta del pasaje narrado (dentro de MAX_MATERIAL_TEXT_RATIO).
  let materialTextShots: Set<string> | undefined;
  if (anchored0 && !sequences && !replayOnly && runtime.materialPreflight !== false) {
    const aiVideoForPlan = allocation.maxAiVideoClips > 0 && (runtime.videoProvider !== undefined ? runtime.videoProvider !== null : (runtime.aiVideoEnabled ?? isLongFormAiVideoConfigured()));
    const material = await materialAvailabilityPreflight({
      plan,
      allocation,
      beats: beats as ProductionPlanBeatInput[],
      topic,
      footageProvider: resolvedProviders.footageProvider,
      aiVideoEnabled: aiVideoForPlan,
      verifiedAssets,
      completedStock: async (shotId) => {
        const record = await store.read(shotId, "stock");
        return record?.status === "COMPLETED" ? { sourceId: record.identity?.sourceId, canonicalUrl: record.identity?.canonicalUrl } : null;
      },
    });
    runtime.onMaterialPreflight?.(material);
    if (material.status === "unavoidable_gap") {
      // Pocas carencias sustituibles: tarjeta con el pasaje narrado (gratis, nunca una imagen ajena), registrada como
      // desviación. Más que eso, o alguna escena de identidad/prueba sin contrato: se detiene antes de gastar.
      const fallback = materialTextFallback(material, runtime.materialTextRatio ?? MAX_MATERIAL_TEXT_RATIO);
      if (!fallback) throw new LongFormMaterialUnavailableError(material.missing);
      materialTextShots = fallback;
      for (const m of material.missing) {
        await budget.recordDeviation({ shotId: m.shotId, planned: m.plannedType, executed: "text",
          reason: `sin material de archivo pertinente y único (${m.reason}); tarjeta con el pasaje narrado (máx. ${Math.round(MAX_MATERIAL_TEXT_RATIO * 100)} % de las escenas de archivo)` });
      }
    }
    if (material.status === "temporary_error") throw new LongFormMaterialPreflightTemporaryError(material.temporary);
  }
  // ADVANCE 2: techo TOTAL del pedido (todas las etapas, calculador de PR173), aplicado en el ledger ANTES de
  // la primera llamada pagada. Cuenta gasto previo del pedido (incl. investigación+guion), reservas pendientes y
  // ambiguas, y la operación nueva. Un reintento relee la autorización guardada y nunca la amplía.
  let ttsBudgetGuard: TtsCostGuard | undefined;
  let gapFillBudget: GapFillBudget | undefined;
  if (!replayOnly && runtime.requestBudget !== false) {
    const rb = runtime.requestBudget || {};
    const scriptScopes = rb.scriptScopes ?? (await defaultScriptScopes(supabase, requestId));
    const scopes = [requestId, ...scriptScopes];
    const inner = paidCalls.ledger;
    if (!inner.listByProjects) throw new Error("El ledger no permite sumar el gasto del pedido: no se inicia una producción sin presupuesto total aplicable.");
    const scriptOps = scriptScopes.length ? await inner.listByProjects(scriptScopes) : [];
    const scriptSpent = requestSpend(scriptOps).totalUsd;
    const musicName = resolvedProviders.musicProvider?.name ?? "none";
    const musicEstimate = process.env.BEATOVEN_ESTIMATED_COST_USD;
    const musicCeiling = musicName === "beatoven" ? (musicEstimate !== undefined && musicEstimate !== "" && Number.isFinite(Number(musicEstimate)) ? Number(musicEstimate) : null) : 0;
    const stages: PilotStageEstimate[] = [
      { stage: "research", ceilingUsd: 0, retryPolicy: "reuse_paid_results", note: "incluida en «script»: mismo proyecto del ledger del guion" },
      { stage: "script", ceilingUsd: scriptSpent, retryPolicy: "reuse_paid_results", note: "gasto ya registrado (comprometido + pendiente/ambiguo) del guion e investigación" },
      { stage: "style", ceilingUsd: 0, retryPolicy: "reuse_paid_results", note: chosenRecraft
        ? "creación del estilo Recraft (USD 0.005) incluida en «images»: cada imagen se estima como si creara el estilo"
        : "Long Form sin estilo propio: imágenes del proveedor por defecto" },
      { stage: "voice", ceilingUsd: narrationUsd, retryPolicy: "reuse_paid_results" },
      { stage: "images", ceilingUsd: conservative.imageUsd * allocation.maxAiImageGenerations, retryPolicy: "reuse_paid_results" },
      { stage: "video", ceilingUsd: conservative.clipUsd * allocation.maxAiVideoClips, retryPolicy: "reuse_paid_results" },
      { stage: "music", ceilingUsd: musicCeiling, retryPolicy: "reuse_paid_results", note: musicName === "beatoven" ? "BEATOVEN_ESTIMATED_COST_USD" : `proveedor ${musicName} sin cargo por llamada` },
      // Render costeado (PRICING_RENDER_USD_PER_MINUTE): techo = intentos máximos × timeout del job long_form × tarifa.
      { stage: "render", ceilingUsd: renderCeilingUsd(requestedDurationSeconds), retryPolicy: "reuse_paid_results", note: `cubre ${MAX_RENDER_ATTEMPTS} intentos × ${longFormRenderTimeout(requestedDurationSeconds).jobMinutes} min; cada intento factura sus minutos; fuera del ledger` },
    ];
    const auth = await authorizeRequestBudget({
      requestId,
      stages,
      contingencyPct: rb.contingencyPct ?? Number(process.env.LONG_FORM_BUDGET_CONTINGENCY_PCT || "20"),
      hardMaxUsd: rb.hardMaxUsd ?? requestMaxTotalUsd,
      ledgerScopes: scopes,
      store: rb.store ?? storageAuthorizationStore(supabase as never, STORAGE_BUCKET),
    });
    rb.onAuthorized?.(auth, requestSpend(await inner.listByProjects(auth.ledgerScopes)));
    const gapFillCfg = chosenRecraft ? parseScopedGapFill(process.env.LONG_FORM_RECRAFT_GAP_FILL, requestId) : null;
    if (gapFillCfg) {
      gapFillBudget = await GapFillBudget.open(supabaseGapFillStore(supabase, requestId, STORAGE_BUCKET), gapFillCfg);
    }
    const renderCeiling = auth.stageCeilings.render ?? 0;
    const baseLedgerCap = Math.max(0, auth.ceilingUsd - renderCeiling);
    const effectiveLedgerCap = gapFillCfg
      ? Math.max(baseLedgerCap, Math.max(0, gapFillCfg.maxTotalUsd - renderCeiling - gapFillCfg.externalFixedUsd))
      : baseLedgerCap;
    // El render no pasa por el ledger: su techo se descuenta del disponible para proveedores de pago.
    const budgeted = withRequestBudget(inner, { ceilingUsd: effectiveLedgerCap, ledgerScopes: auth.ledgerScopes });
    paidCalls.ledger = budgeted;
    // La caché TTS marca STARTED antes del gate: el techo se comprueba ANTES (costGuard), sin escribir nada.
    ttsBudgetGuard = {
      estimateCostUsd: (text: string) => (text.length / 1000) * getPricingConfig().elevenLabsUsdPer1kChars,
      assertCanSpend: (usd: number) => budgeted.precheck(usd, "tts"),
      recordSpend: () => {},
    };
  }
  const uploadArtifact = runtime.uploadArtifact ?? ((path: string, buffer: Buffer, ct: string) => uploadToStorage(supabase, path, buffer, ct));

  await onProgress?.("scripting");
  await onProgress?.("storyboard", { completed: 0, total: beats.length, label: "narraciones" });
  assertNotProtectedOverwrite(requestId, "long-form-render");
  console.log("[atomivid:quality-standard]", JSON.stringify({ requestId, standardVersion: YOUTUBE_LONG_FORM_CINEMATIC_PREMIUM_V1.id }));
  validateEditorialSubtitlesBeforeTts(beats.map((b) => b.narration));

  const baseSynth: BeatSynthesizer =
    runtime.synthesizeBeat ??
    (replayOnly
      ? (voiceProvider, beat, lang) =>
          loadProductionCachedBeatNarration(supabase, voiceProvider.name, beat, lang, {
            videoId: requestId,
            voiceIdentity: getVoiceIdentity(lang === "en" ? "en" : "es", effectiveVoiceId),
          })
      : null) ??
    ((voiceProvider, beat, lang) =>
      synthesizeBeatNarrationProductionCached(supabase, voiceProvider, beat, lang, {
        ledger: paidCalls.ledger,
        videoId: requestId,
        voiceIdentity: getVoiceIdentity(lang === "en" ? "en" : "es", effectiveVoiceId),
        ...(ttsBudgetGuard ? { costGuard: ttsBudgetGuard } : {}),
      }));
  let synthesized = 0;
  const synthesizeWithProgress: BeatSynthesizer = async (voiceProvider, beat, lang) => {
    const result = await baseSynth(voiceProvider, beat, lang);
    synthesized += 1;
    await onProgress?.("storyboard", { completed: synthesized, total: beats.length, label: "narraciones" });
    return result;
  };
  // Plan = contrato de ejecución también en número de escenas: cada beat se
  // reparte en las escenas que se mostraron al confirmar (si la duración
  // real narrada lo permite). Planes sin beatShotCounts (anteriores) usan
  // el reparto por defecto, idéntico al de su ejecución original.
  const plannedShotCounts = plan.beatShotCounts;
  // Planes v3+: cada escena se ancla al pasaje narrado DURANTE ella con los
  // tiempos reales por palabra (scene-anchoring.ts). v1/v2: sin cambios.
  const anchored = usesAnchoredVisuals(plan);
  const shotsForPlannedSpan = (spanInput: Parameters<typeof shotsForSpan>[0] & { words?: import("@/lib/providers/types").WordTiming[] }) =>
    sequences
      ? // v5: los planos salen de los ROLES resueltos (no del reparto de 3–8 s por duración).
        sequenceShotsForSpan({ beatId: spanInput.beatId, startSec: spanInput.startSec, endSec: spanInput.endSec, narration: spanInput.narration, words: spanInput.words, sequences })
      : shotsForSpan({
          ...spanInput,
          targetCount: plannedShotCounts?.[spanInput.beatId],
          anchoring: anchored ? { words: spanInput.words } : undefined,
        });
  const personActions = usesVisualIdentity(plan) ? personActionIndex(beats as { visuals?: unknown }[]) : undefined;
  const timeline = await buildLongFormTimeline(
    resolvedProviders.voiceProvider,
    beats,
    language,
    shotsForPlannedSpan,
    synthesizeWithProgress,
    plan.strategy,
    // Las escenas se re-derivan del guion: solo un plan v4 lee clase e identidad.
    (beat) => visualsForBeat(beat as { narration: string; visuals?: unknown }, topic, { identity: usesVisualIdentity(plan), personActions }),
  );
  // Narración MEDIDA (ya pagada y guardada en la caché TTS): si quedó muy por debajo de lo pedido, se detiene
  // antes de imágenes, video IA, música y render — nunca un documental corto entregado en silencio.
  assertNarrationCoversRequestedDuration(timeline.durationSeconds, requestedDurationSeconds);
  const finalDurationSeconds = compositionDurationSeconds(timeline.durationSeconds, requestedDurationSeconds);
  const holdOutro = finalDurationSeconds > timeline.durationSeconds + VIDEO_TAIL_SECONDS;

  // Proveedor de video IA real (solo si el plan confirmado tiene clips). Si
  // en este entorno resuelve a fixture (p. ej. falta VEO_API_KEY), el video
  // IA se desactiva ANTES de asignar: esas ranuras se degradan a imagen IA
  // dentro de la allocation, nunca a un clip de fixture en producción.
  let baseVideoProvider: VideoProvider | null = null;
  if (replayOnly) {
    baseVideoProvider = null;
  } else if (runtime.videoProvider !== undefined) {
    baseVideoProvider = runtime.videoProvider;
  } else if (allocation.maxAiVideoClips > 0 && (runtime.aiVideoEnabled ?? isLongFormAiVideoConfigured())) {
    const candidate = getVideoProvider(plan.providers.aiVideo);
    baseVideoProvider = candidate.name === "fixture" && requireReal ? null : candidate;
  }
  const aiVideoEnabled = baseVideoProvider !== null && (runtime.aiVideoEnabled ?? true);
  const limits = {
    ...limitsWithinAllocation(strategyLimits(plan.strategy, plan.estimatedVoiceCostUsd ?? 0, { aiVideoEnabled, units }), allocation),
    // v4: el asignador no pide lo que el Director prohíbe (mismas reglas que al calcular el plan).
    cinematic: usesVisualIdentity(plan),
    // Escenas sin archivo promovidas a imagen IA al configurar (ya dentro de la allocation confirmada).
    promoteToImage: planMaterialPromotions(plan),
    ...(materialTextShots ? { promoteToText: materialTextShots } : {}),
  };
  const allShots = timeline.beats.flatMap((b) => b.shots);
  const beatTypeById = new Map(beats.map((b) => [b.id, b.type as BeatType]));
  // Recraft-first plans (image-priority.ts): the worker re-applies the SAME prioritization to the real-duration shots,
  // capped at the images the plan confirmed. Plans without `imagePriority` keep the strategy cycle exactly as before.
  const allocated = plan.imagePriority?.version === RECRAFT_PRIORITY_VERSION
    ? allocateWithImagePriority(allShots, beatTypeById, plan.imagePriority.plannedImages,
      (s) => allocateShotTypes(s, timeline.durationSeconds, limits),
      { preserveMovingVideo: entertainmentMode }).allocation
    : allocateShotTypes(allShots, timeline.durationSeconds, limits);
  const editingPlans = entertainmentMode
    ? allocated.shots.map((s, idx) => selectSceneEditingIntent(s, beatTypeById.get(s.beatId), idx))
    : undefined;
  if (editingPlans) {
    console.info(
      `[atomivid:long-form:produce] ${requestId} — modo entretenimiento activo: voz=${effectiveVoiceId}, escenasVideoPreferido=${editingPlans.filter((p) => p.preferVideo).length}/${editingPlans.length}`,
    );
  }
  if (plannedShotCounts && allShots.length !== plan.shotCount && !replayOnly) {
    // Nunca en silencio: la duración real narrada no permitió respetar el
    // número de escenas confirmado (queda registrado en el presupuesto).
    await budget.recordDeviation({
      shotId: "*",
      planned: `${plan.shotCount} escenas`,
      executed: `${allShots.length} escenas`,
      reason: `duración real narrada ${Math.round(timeline.durationSeconds)} s vs ${plan.durationSeconds} s estimados — fuera del rango de 3-8 s por escena`,
    });
  }
  if (allocated.aiImageCount !== plan.aiImageCount || allocated.aiVideoClipCount !== plan.aiVideoClipCount) {
    if (replayOnly) {
      throw new LongFormReplayError(
        `la asignación reconstruida (${allocated.aiImageCount} imágenes IA, ${allocated.aiVideoClipCount} clips) difiere del plan (${plan.aiImageCount}, ${plan.aiVideoClipCount})`,
      );
    }
    await budget.recordDeviation({
      shotId: "*",
      planned: `${plan.aiImageCount} imágenes IA, ${plan.aiVideoClipCount} clips de video IA`,
      executed: `${allocated.aiImageCount} imágenes IA, ${allocated.aiVideoClipCount} clips de video IA`,
      reason: "duración real narrada distinta de la estimada — siempre dentro de la allocation confirmada",
    });
  }

  const videoProvider: VideoProvider | undefined =
    baseVideoProvider && limits.aiVideoEnabled && allocated.aiVideoClipCount > 0
      ? wrapDurableVideoProvider(baseVideoProvider, {
          ledger: paidCalls.ledger,
          supabase,
          scopeId: requestId,
          executionMode: "real",
          beforeSubmit: () => budget.reserveAiVideoSubmit(units.veoClipUsd, conservative.clipUsd),
          maxInAttemptResumes: 2,
          resumeBackoffMs: runtime.resumeBackoffMs,
        })
      : undefined;

  // If a V2 full-bleed Recraft style is authorized, identify legacy V1 oval ai_image records once
  // (read-only image inspection, USD 0) so ONLY the oval shots are replaced while valid full-bleed
  // V1 images are kept and reused at USD 0.
  if (gapFillBudget?.styleId && !replayOnly) {
    const ovalIds: string[] = [];
    for (let i = 0; i < allocated.shots.length; i += 8) {
      await Promise.all(
        allocated.shots.slice(i, i + 8).map(async (shot) => {
          const rec = await store.read(shot.id, "ai_image");
          if (rec?.status !== "COMPLETED" || !rec.objectPath || rec.styleId === gapFillBudget!.styleId) return;
          if (gapFillBudget!.shouldReplace(shot.id)) { ovalIds.push(shot.id); return; }
          try {
            const { data, error } = await supabase.storage.from(STORAGE_BUCKET).download(rec.objectPath);
            if (error || !data) return;
            const buf = Buffer.from(await data.arrayBuffer());
            if (await isOvalFramedImage(buf)) ovalIds.push(shot.id);
          } catch {
            // Keep existing cached image if unreadable.
          }
        }),
      );
    }
    if (ovalIds.length > 0) await gapFillBudget.setReplaceShotIds(ovalIds);
  }

  // Registro de identidad del documental (v3): se siembra SOLO con los recursos
  // vigentes de intentos anteriores (nunca curaduría revocada/alterada ni óvalos V1 por reemplazar).
  const priorTextDeviations = new Set(budget.snapshot().deviations.filter((d) => d.executed === "text").map((d) => d.shotId));
  const registry = anchored ? new DocumentAssetRegistry() : undefined;
  const conceptTracker = anchored ? new DocumentConceptTracker({ totalPlannedScenes: allocated.shots.length }) : undefined;
  if (registry) {
    for (let i = 0; i < allocated.shots.length; i += 10) {
      await Promise.all(
        allocated.shots.slice(i, i + 10).map(async (shot) => {
          for (const kind of ["stock", "ai_image", "ai_video"] as const) {
            const record = await store.read(shot.id, kind);
            if (record?.status !== "COMPLETED" || !record.identity) continue;
            if (kind === "stock" && !isCachedStockStillValid(record, shot.anchoredVisual, verifiedAssets)) continue;
            if (kind === "ai_image" && !isCachedAiImageStillValid(record, shot.id, gapFillBudget)) continue;
            registry.register(shot.id, record.identity);
            conceptTracker?.record({
              sceneId: shot.id,
              text: [shot.visualIntent, record.selection?.candidateDescription].filter(Boolean).join(" "),
              modality: kind === "stock" ? "cinematic_footage" : "ai_recreation",
            });
          }
        }),
      );
    }
  }

  await onProgress?.("assets", { completed: 0, total: allocated.shots.length, label: "escenas" });
  let shotsDone = 0;
  // A stock search waiting for the Pexels rate-limit window keeps the production's heartbeat alive.
  setFootageWaitBeat(() => onProgress?.("assets", { completed: shotsDone, total: allocated.shots.length, label: "escenas" }));
  let aiVideoLedger = emptyAiVideoLedgerState();
  let spentUsd = 0;
  let storageBytes = 0;
  let footageCount = 0;
  let aiImageCostUsd = 0;
  let aiVideoCostUsd = 0;
  let aiVideoClipsUsed = 0;
  let deviations = 0;
  let degradedToText = 0;
  const visualBible = anchored
    ? buildDocumentaryVisualBible({ topic, language, durationMinutes: Math.max(1, Math.round(timeline.durationSeconds / 60)) })
    : undefined;
  const beatEmotionalTone: Record<string, string> = {};
  for (const b of beats) {
    const tone = (b as { emotionalTone?: unknown }).emotionalTone;
    if (typeof tone === "string" && tone.trim()) beatEmotionalTone[b.id] = tone.trim();
  }
  const visionReview =
    runtime.visionReview !== undefined
      ? (runtime.visionReview ?? undefined)
      : !replayOnly && anchored && isVisionReviewEnabled()
        ? createPipelineVisionReviewer(supabase, { requestId, topicContext: topic })
        : undefined;
  const executions: ShotExecution[] = [];
  for (const [index, shot] of allocated.shots.entries()) {
    const execution = await executeShot(
      shot,
      {
        ledger: paidCalls.ledger,
        topic,
        footageProvider: resolvedProviders.footageProvider,
        imageProvider: resolvedProviders.imageProvider,
        ...(imageStyle ? { imageStyle } : {}),
        videoProvider,
        store,
        budget,
        units,
        conservativeImageUsd: conservative.imageUsd,
        aiVideoCostConfig: limits.aiVideoCostConfig,
        totalDurationSec: timeline.durationSeconds,
        requireReal,
        metadata: { requestId },
        replayOnly,
        visualPipeline: anchored ? "anchored_v1" : undefined,
        registry,
        conceptTracker,
        shotIndex: index,
        identify: runtime.identify,
        verifiedAssets,
        ...(visualBible ? { visualBible, beatEmotionalTone } : {}),
        ...(gapFillBudget ? { gapFill: gapFillBudget } : {}),
        ...(visionReview ? { visionReview } : {}),
        ...(entertainmentMode && (editingPlans?.[index]?.preferVideo ?? true) ? { preferVideoForStock: true } : {}),
      },
      aiVideoLedger,
    );
    // Una escena que ya fue tarjeta (carencia/degradación) en la ejecución
    // original — registrada en el presupuesto durable — se reproduce igual.
    const priorTextFallback = execution.executedType === "text" && priorTextDeviations.has(shot.id);
    if (replayOnly && !priorTextFallback && (execution.deviation || !(execution.reused || execution.executedType === "text"))) {
      throw new LongFormReplayError(
        `la escena ${shot.id} no se reproduce igual que en la ejecución original (${execution.deviation ? `${execution.deviation.planned} → ${execution.deviation.executed}: ${execution.deviation.reason}` : "asset no reutilizado"})`,
      );
    }
    aiVideoLedger = execution.aiVideoLedger;
    executions.push(execution);
    storageBytes += execution.bufferBytes;
    if (!execution.reused) spentUsd += execution.costUsd;
    if (execution.executedType === "stock_video" || execution.executedType === "ken_burns_image") footageCount += 1;
    if (execution.executedType === "generated_placeholder") {
      aiImageCostUsd += execution.attributedCostUsd;
    }
    if (execution.executedType === "ai_video") {
      aiVideoClipsUsed += 1;
      aiVideoCostUsd += execution.attributedCostUsd;
    }
    if (execution.deviation) {
      deviations += 1;
      if (execution.deviation.executed === "text") degradedToText += 1;
      await budget.recordDeviation({ shotId: shot.id, ...execution.deviation });
    }
    shotsDone = index + 1;
    await onProgress?.("assets", { completed: index + 1, total: allocated.shots.length, label: "escenas" });
  }
  // Hydrate dhash256 on legacy cached images (no dhash256 stored yet) ONLY when two distinct-sha256
  // shots collide under the coarse 9×8 dHash (e.g., Recraft style framing). Zero API cost; keeps
  // real resized/recompressed duplicate detection strict while eliminating false positives.
  if (anchored) {
    const need256 = new Set<number>();
    const mediaIdx = executions.map((ex, idx) => ({ ex, idx })).filter(({ ex }) => ex.asset.kind === "media" && ex.asset.mediaType === "image" && ex.assetMeta?.identity?.dhash);
    for (let a = 0; a < mediaIdx.length; a++) {
      for (let b = a + 1; b < mediaIdx.length; b++) {
        const idA = mediaIdx[a].ex.assetMeta!.identity!;
        const idB = mediaIdx[b].ex.assetMeta!.identity!;
        if (idA.sha256 && idB.sha256 && idA.sha256 === idB.sha256) continue;
        if (idA.dhash256 && idB.dhash256) continue;
        if (hammingHex(idA.dhash!, idB.dhash!) <= PERCEPTUAL_DUPLICATE_MAX_DISTANCE) {
          if (!idA.dhash256) need256.add(mediaIdx[a].idx);
          if (!idB.dhash256) need256.add(mediaIdx[b].idx);
        }
      }
    }
    const indices = [...need256];
    for (let k = 0; k < indices.length; k += 8) {
      await Promise.all(indices.slice(k, k + 8).map(async (idx) => {
        const ex = executions[idx];
        const objPath = ex.assetMeta?.objectPath;
        if (!objPath || !ex.assetMeta?.identity) return;
        try {
          let buf: Buffer | null = (await store.getObject?.(objPath)) ?? null;
          if (!buf) {
            const { data, error } = await supabase.storage.from(STORAGE_BUCKET).download(objPath);
            if (error || !data) return;
            buf = Buffer.from(await data.arrayBuffer());
          }
          ex.assetMeta.identity.dhash256 = await dhash256Image(buf);
        } catch {
          // Fail closed: keep legacy dhash comparison when the image cannot be re-hashed.
        }
      }));
    }
  }
  // Informe visual PREVIO al render (se guarda siempre, antes de cualquier
  // control que pueda detener la producción: las carencias quedan visibles).
  const visualReport = buildVisualReport({ requestId, planVersion: plan.version, topic, shots: allocated.shots, executions });
  const saveReport =
    runtime.saveVisualReport ??
    (async (report: VisualReport) => {
      await supabase.storage
        .from(STORAGE_BUCKET)
        .upload(`${requestId}/state/visual-report.json`, Buffer.from(JSON.stringify(report, null, 2)), { contentType: "application/json", upsert: true });
    });
  await saveReport(visualReport).catch((err) => {
    console.warn(`[atomivid:long-form:produce] ${requestId} — no se pudo guardar el informe visual:`, err instanceof Error ? err.message : err);
  });
  assertVisualQuality(visualReport);

  if (allocated.shots.length > 0 && degradedToText / allocated.shots.length > MAX_TEXT_FALLBACK_RATIO) {
    throw new LongFormQualityError(degradedToText, allocated.shots.length);
  }

  const baseScenes = allocated.shots.map((shot, i) => ({
    id: shot.id,
    startSeconds: shot.startSec,
    endSeconds: shot.endSec,
    asset: executions[i].asset,
    motion: shot.motion,
  }));
  // v3: cortes alineados a la voz real, dirección de montaje editorial,
  // procedencia visible y carencias marcadas (nunca pasan por terminadas).
  // v1/v2 y la recuperación de planes anteriores: sin cambios.
  const cinematicForRender = visualReport.cinematic?.scenes
    ? mitigateCameraMonotony(visualReport.cinematic.scenes)
    : undefined;
  if (cinematicForRender && cinematicForRender.mitigatedCount > 0) {
    console.info(
      `[atomivid:long-form:produce] ${requestId} — monotonía de cámara mitigada en ${cinematicForRender.mitigatedCount} plano(s) antes del render`,
    );
  }
  const anchoredScenes = anchored
    ? directAnchoredScenes(baseScenes, executions, timeline.words, cinematicForRender?.decisions)
    : baseScenes;
  // v5: escala y encuadre por ROL sobre escenas que ya pasaron por la verdad (mismo recurso, procedencia y crédito).
  const geography = new Map<number, LongFormCuratedSvgGraphic>();
  if (sequences && verifiedAssets && runtime.curatedSvgMarkup) {
    for (let i = 0; i < allocated.shots.length; i++) {
      const shot = allocated.shots[i];
      const meta = executions[i]?.assetMeta;
      if (shot.sequenceSlot?.role !== "GEOGRAPHY" || !shot.anchoredVisual || !meta?.objectPath) continue;
      // Solo el registro de CONFIANZA que el ejecutor usó (misma página de origen) y su SVG intacto.
      const record = verifiedAssets.recordsFor(shot.anchoredVisual).find((r) => r.sourceUrl === meta.provenance?.pageUrl);
      const markup = await runtime.curatedSvgMarkup(meta.objectPath);
      const graphic = markup ? curatedSvgGraphic(record, markup) : null;
      if (graphic) geography.set(i, graphic);
    }
  }
  const sequenceScenes = sequences ? directSequenceScenes(anchoredScenes, allocated.shots, executions, { geography: (i) => geography.get(i) ?? null }) : anchoredScenes;
  // v6 (offline): peso del momento DESPUÉS de la verdad — solo presentación de lo ya ejecutado.
  const impactScenes = sequences && usesImpactDirection(plan) ? directImpactScenes(sequenceScenes, allocated.shots, executions) : sequenceScenes;
  const postDirected = mitigatePostDirectionCamera(impactScenes as LongFormShotScene[]);
  if (postDirected.mitigatedCount > 0) {
    console.info(
      `[atomivid:long-form:produce] ${requestId} — cámara post-dirección diversificada en ${postDirected.mitigatedCount} plano(s) WIDE bleed`,
    );
  }
  const impactScenesTyped: LongFormShotScene[] = postDirected.scenes;
  // Armonía cromática sutil y cámara con curva sinusoidal (eased) para planos de medios no-archivo:
  // nunca toca `preset` de época ni altera procedencia/créditos/carencias.
  const shotScenes: LongFormShotScene[] = visualBible
    ? impactScenesTyped.map((scene) => {
        if (scene.asset.kind !== "media" || !scene.direction) return scene;
        const hasArchivalPreset = Boolean(scene.direction.look?.preset);
        const harmonyLook = hasArchivalPreset
          ? scene.direction.look
          : {
              ...visualBible.harmonyLook,
              ...(scene.direction.look ?? {}),
            };
        return {
          ...scene,
          direction: {
            ...scene.direction,
            eased: true,
            ...(harmonyLook ? { look: harmonyLook } : {}),
          },
        };
      })
    : impactScenesTyped;
  if (sequences && usesImpactDirection(plan)) {
    const hook = hookStatus(shotScenes);
    const dirFindings = sequenceDirectionFindings(shotScenes, allocated.shots);
    console.info(
      `[atomivid:long-form:produce] ${requestId} — gancho v6: ${hook.status} (${hook.reason}), dirección: ${dirFindings.length} hallazgo(s)`,
    );
  }

  const emphasisSet = buildEmphasisSet([]);
  // v3: ningún subtítulo cruza un corte de escena; v1/v2 sin cambios.
  const captions = anchored
    ? captionsWithinScenes(timeline.words, shotScenes, (w) => buildCaptions(w, emphasisSet))
    : buildCaptions(timeline.words, emphasisSet);
  const narrationGaps = withClosingSilence(
    computeNarrationGaps(timeline.words),
    timeline.words,
    finalDurationSeconds,
  );
  // Puerta FINAL de entrega (v3+): ninguna escena con «Material pendiente» llega al render, a la música ni a la
  // subida. El informe visual ya quedó guardado; nada se borra. Sin reintento automático ni gasto adicional.
  const pendingScenes = (shotScenes as LongFormShotScene[]).filter((s) => s.pending).map((s) => ({ sceneId: s.id, reason: s.pending as string }));
  // The prepared scenes reported with pending material are the ones that would render (same tail coverage).
  if (pendingScenes.length > 0) throw new LongFormPendingMaterialError(pendingScenes, { scenes: coverVideoTail(shotScenes as LongFormShotScene[], finalDurationSeconds, holdOutro), captions });

  const fullNarrationText = beats.map((b) => b.narration).join(" ");
  let music: MusicResult | null = null;
  let musicFallbackReason: string | null = null;
  try {
    music = await gatedMusicTrack({ ...paidCalls, musicProvider: resolvedProviders.musicProvider, estimatedCostUsd: Number(process.env.BEATOVEN_ESTIMATED_COST_USD || "0") }, {
      durationSeconds: finalDurationSeconds,
      style: selectNicheMusicStyle(topic),
      topic,
      scriptText: fullNarrationText,
      language,
      seed: requestId,
    });
  } catch (err) {
    if (err instanceof SupplyUnavailableError) throw err;
    musicFallbackReason = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    console.warn(`[atomivid:long-form:produce] ${requestId} — no se pudo obtener música, el documental se genera sin ella:`, musicFallbackReason);
  }
  let musicUrl: string | undefined;
  let musicSourceDurationSeconds = 0;
  if (music) {
    storageBytes += music.audioBuffer.byteLength;
    musicSourceDurationSeconds = measureAudioSeconds(music.audioBuffer, music.extension) ?? 0;
    console.info(
      `[atomivid:long-form:produce] ${requestId} — música medida: ${musicSourceDurationSeconds > 0 ? `${musicSourceDurationSeconds.toFixed(3)}s` : "desconocida (offsets fijados a 0s)"}`,
    );
    musicUrl = (await uploadArtifact(`${artifactPrefix}/music.${music.extension}`, music.audioBuffer, music.mimeType)).url;
  }
  // Modo entretenimiento V6: cargar paleta multipista YA licenciada en `MUSIC_MANIFEST` (USD 0)
  // para rotación por emoción, atmósfera (`ambience`) y cero monotonía de pista única.
  const effectiveMixProfile = resolveMixProfile(runtime.mixProfileId ?? DEFAULT_DOCUMENTARY_MIX_PROFILE);
  const soundtrackTracks: SoundtrackTrackInput[] = [];
  const loadedTrackBuffers = new Map<string, { buffer: Buffer; extension: string }>();
  const enrichedTrackCatalog: ExtendedMusicTrackEntry[] = [];
  if (entertainmentMode && !runtime.soundCues) {
    const palette = selectEntertainmentSoundtrackPalette(undefined, topic);
    const loadLibraryTrack =
      runtime.loadMusicTrack ??
      (async (trackId: string): Promise<MusicResult | null> => {
        const entry = MUSIC_MANIFEST.find((t) => t.id === trackId);
        if (!entry) return null;
        try {
          const signedUrl = await signMusicLibraryUrl(supabase, entry.storagePath);
          const resp = await fetch(signedUrl);
          if (!resp.ok) return null;
          const buf = Buffer.from(await resp.arrayBuffer());
          const ext = entry.storagePath.toLowerCase().endsWith(".wav") ? "wav" : entry.storagePath.toLowerCase().endsWith(".ogg") ? "ogg" : "mp3";
          const mimeType = resp.headers.get("content-type")?.split(";")[0]?.trim() || (ext === "wav" ? "audio/wav" : ext === "ogg" ? "audio/ogg" : "audio/mpeg");
          return {
            audioBuffer: buf,
            durationSeconds: finalDurationSeconds,
            mimeType,
            extension: ext,
            track: {
              provider: entry.provider,
              trackId: entry.id,
              title: entry.title,
              author: entry.author,
              sourceUrl: entry.sourceUrl,
              license: entry.license,
              tones: entry.tones,
            },
          };
        } catch (err) {
          console.warn(`[atomivid:long-form:produce] ${requestId} — pista de paleta ${trackId} no disponible:`, err instanceof Error ? err.message : err);
          return null;
        }
      });
    for (const item of palette) {
      const loaded = await loadLibraryTrack(item.id);
      if (!loaded) continue;
      storageBytes += loaded.audioBuffer.byteLength;
      const dur = measureAudioSeconds(loaded.audioBuffer, loaded.extension) ?? 0;
      const uploaded = await uploadArtifact(`${artifactPrefix}/music-${item.id}.${loaded.extension}`, loaded.audioBuffer, loaded.mimeType);
      loadedTrackBuffers.set(item.id, { buffer: loaded.audioBuffer, extension: loaded.extension });
      const manifestEntry = MUSIC_MANIFEST.find((t) => t.id === item.id);
      if (manifestEntry) {
        enrichedTrackCatalog.push(enrichManifestTrack(manifestEntry, { durationSeconds: dur > 0 ? dur : undefined }));
      }
      soundtrackTracks.push({
        id: item.id,
        url: uploaded.url,
        sourceDurationSeconds: dur,
        mood: item.mood,
        title: loaded.track?.title,
        author: loaded.track?.author,
        license: loaded.track?.license,
      });
    }
    if (!loadedTrackBuffers.has(DEFAULT_AMBIENCE_TRACK_ID) && MUSIC_MANIFEST.some((t) => t.id === DEFAULT_AMBIENCE_TRACK_ID)) {
      const ambLoaded = await loadLibraryTrack(DEFAULT_AMBIENCE_TRACK_ID);
      if (ambLoaded) {
        storageBytes += ambLoaded.audioBuffer.byteLength;
        loadedTrackBuffers.set(DEFAULT_AMBIENCE_TRACK_ID, { buffer: ambLoaded.audioBuffer, extension: ambLoaded.extension });
      }
    }
    if (soundtrackTracks.length > 0) {
      console.info(
        `[atomivid:long-form:produce] ${requestId} — paleta musical cargada (${soundtrackTracks.length} pistas licenciadas USD 0, perfil=${effectiveMixProfile.id}, ambience=${loadedTrackBuffers.has(DEFAULT_AMBIENCE_TRACK_ID) ? DEFAULT_AMBIENCE_TRACK_ID : "auto"}): ${soundtrackTracks.map((t) => `${t.id}:${t.mood}`).join(", ")}`,
      );
    }
  }
  const musicTimelinePlan: MusicTimelinePlan | undefined =
    entertainmentMode && enrichedTrackCatalog.length > 0
      ? planDocumentaryMusicTimeline({
          beats: timeline.beats.map((tb) => ({
            id: tb.id,
            type: tb.type,
            narration: tb.narration,
            startSeconds: tb.startTargetSec,
            endSeconds: tb.endTargetSec,
          })),
          catalog: enrichedTrackCatalog,
          totalDurationSeconds: finalDurationSeconds,
        })
      : undefined;
  if (musicTimelinePlan) {
    console.info(
      `[atomivid:long-form:produce] ${requestId} — memoria musical global: pistas=${musicTimelinePlan.diversity.trackCount}, reutilizaciones=${musicTimelinePlan.diversity.reuseCount}, violacionesCooldown=${musicTimelinePlan.diversity.cooldownViolations}, descansoAmbiente=${musicTimelinePlan.diversity.ambienceRestSeconds.toFixed(1)}s`,
    );
  }
  const soundBeats = timeline.beats.map((tb) => {
    const rawTension = (tb as { tension?: unknown }).tension;
    const tension: "rise" | "release" | "reflection" | undefined =
      rawTension === "rise" || rawTension === "release" || rawTension === "reflection"
        ? rawTension
        : undefined;
    return {
      id: tb.id,
      startSeconds: tb.startTargetSec,
      endSeconds: tb.endTargetSec,
      type: tb.type,
      emotionalTone: tb.emotionalTone,
      ...(tension ? { tension } : {}),
    };
  });
  let entertainmentSound: EntertainmentSoundScore | undefined;
  const resolvedSoundCues =
    runtime.soundCues ??
    (anchored && (musicUrl || soundtrackTracks.length > 0)
      ? entertainmentMode
        ? (entertainmentSound = buildEntertainmentSoundScore({
            musicUrl: musicUrl ?? soundtrackTracks[0]?.url ?? "",
            durationSeconds: finalDurationSeconds,
            sourceDurationSeconds: musicSourceDurationSeconds,
            topic,
            beats: soundBeats,
            sfxUrls: runtime.sfxUrls,
            ...(soundtrackTracks.length > 0 ? { musicTracks: soundtrackTracks } : {}),
          })).cues
        : musicUrl
          ? buildDocumentarySoundCues({
              musicUrl,
              durationSeconds: finalDurationSeconds,
              sourceDurationSeconds: musicSourceDurationSeconds,
              topic,
              beats: soundBeats,
            })
          : undefined
      : undefined);
  if (entertainmentSound) {
    const d = entertainmentSound.diagnostics;
    console.info(
      `[atomivid:long-form:produce] ${requestId} — partitura cine: perfil=${d.mixProfile}, pistas=${d.distinctMusicTrackCount} (${d.distinctMusicTrackIds.join(",")}), musicDb=${d.effectiveMusicDbUnderVoice}dB, ambience=${Math.round(d.ambienceCoverageShare * 100)}%, crescendos=${d.crescendoArcCount}, crossfades=${d.crossfadeTransitionCount}, sfx=${d.effectCueCount}, silencios=${d.dramaticSilenceCount}`,
    );
  } else if (resolvedSoundCues && resolvedSoundCues.length > 0) {
    const soundDiag = buildSoundDesignDiagnostics(resolvedSoundCues, finalDurationSeconds);
    if (!soundDiag.continuousCoverage || soundDiag.abruptPivotCount > 0) {
      console.warn(
        `[atomivid:long-form:produce] ${requestId} — diagnóstico sonoro: cobertura=${soundDiag.continuousCoverage}, huecos=${soundDiag.uncoveredGapSeconds}s, pivotesAbruptos=${soundDiag.abruptPivotCount}`,
      );
    } else {
      console.info(
        `[atomivid:long-form:produce] ${requestId} — diseño sonoro verificado: ${soundDiag.arcCount} arcos, deltaMax=${soundDiag.maxGainDelta}, startsUnicos=${soundDiag.distinctSourceStarts}`,
      );
    }
  }

  // Gate creativo/comercial V6 (solo modo entretenimiento): separado del PASS técnico.
  // REGLA INNEGOCIABLE: solo `stock_video`/`ai_video` suman `trueMotionSeconds`;
  // y la música de fondo solo aprueba cuando `verifyFinalMp4Soundtrack()` la mide EN EL MP4 FINAL.
  const computeCreativeGate = (measuredAudio: {
    integratedLufs: number | null;
    truePeakDbtp: number | null;
    measuredMusicGapDb: number | null;
    unintendedSilenceSeconds: number | null;
    measuredVoiceOverMusicSeparationDb?: number | null;
    musicPauseJumpDb?: number | null;
    usedHybridPerfilB?: boolean;
  }): CreativeCommercialGateResult => {
    const openingCap = Math.min(ENTERTAINMENT_MODE_TARGETS.openingShowcaseSeconds, finalDurationSeconds);
    let trueMotionSeconds = 0;
    let presentationMotionSeconds = 0;
    let staticSeconds = 0;
    let cardSeconds = 0;
    let openingTrueMotionSeconds = 0;
    for (let i = 0; i < allocated.shots.length; i++) {
      const sh = allocated.shots[i];
      const ex = executions[i];
      const dur = Math.max(0, sh.endSec - sh.startSec);
      const isVideo = ex?.asset.kind === "media" && ex.asset.mediaType === "video";
      const isCard = ex?.asset.kind === "graphic";
      if (isVideo) {
        trueMotionSeconds += dur;
        const overlap = Math.max(0, Math.min(sh.endSec, openingCap) - Math.max(sh.startSec, 0));
        openingTrueMotionSeconds += overlap;
      } else if (isCard) {
        cardSeconds += dur;
        staticSeconds += dur;
      } else {
        presentationMotionSeconds += dur;
      }
    }
    const curiosityEventCount = beats.reduce((sum, b) => {
      const isTurn = b.type === "hook" || b.type === "twist" || b.type === "insight" || b.type === "payoff";
      const hasQuestion = /[¿?]/.test(b.narration);
      return sum + (isTurn ? 1 : 0) + (!isTurn && hasQuestion ? 1 : 0);
    }, 0);
    const effectCueCount = entertainmentSound?.diagnostics.effectCueCount ?? (resolvedSoundCues?.filter((c) => c.role === "effect").length ?? 0);
    const dramaticSilenceCount = entertainmentSound?.diagnostics.dramaticSilenceCount ?? 0;
    return evaluateCreativeCommercialGate({
      technicalPass: true,
      durationSeconds: finalDurationSeconds,
      trueMotionSeconds,
      presentationMotionSeconds,
      staticSeconds,
      cardSeconds,
      openingTrueMotionSeconds,
      openingDurationSeconds: openingCap,
      uniqueAssetCount: visualReport.summary.uniqueAssets,
      totalVisualSceneCount: visualReport.summary.mediaScenes,
      openingNarration: (beats[0]?.narration ?? "").slice(0, 220),
      title: topic,
      titleThumbnailHookAligned: runtime.titleThumbnailHookAligned ?? false,
      curiosityEventCount,
      scenesWithIntentCount: editingPlans?.length ?? 0,
      totalSceneCount: allocated.shots.length,
      voiceId: resolvedProviders.voiceProvider.voiceId ?? effectiveVoiceId ?? "",
      integratedLufs: measuredAudio.integratedLufs,
      truePeakDbtp: measuredAudio.truePeakDbtp,
      effectCueCount,
      dramaticSilenceCount,
      distinctMusicTrackCount: musicTimelinePlan?.diversity.trackCount ?? entertainmentSound?.diagnostics.distinctMusicTrackCount,
      ambienceCoverageShare: entertainmentSound?.diagnostics.ambienceCoverageShare,
      effectiveMusicDbUnderVoice: measuredAudio.usedHybridPerfilB
        ? effectiveMixProfile.musicUnderVoiceDb
        : entertainmentSound?.diagnostics.effectiveMusicDbUnderVoice,
      crescendoArcCount: entertainmentSound?.diagnostics.crescendoArcCount,
      measuredMusicGapDb: measuredAudio.measuredMusicGapDb,
      unintendedSilenceSeconds: measuredAudio.unintendedSilenceSeconds,
      ...(measuredAudio.usedHybridPerfilB
        ? {
            mixProfile: effectiveMixProfile.id,
            measuredVoiceOverMusicSeparationDb: measuredAudio.measuredVoiceOverMusicSeparationDb ?? null,
            musicPauseJumpDb: measuredAudio.musicPauseJumpDb ?? null,
          }
        : {}),
    });
  };
  let creativeGate: CreativeCommercialGateResult | undefined;
  if (entertainmentMode) {
    creativeGate = computeCreativeGate({
      integratedLufs: null,
      truePeakDbtp: null,
      measuredMusicGapDb: null,
      unintendedSilenceSeconds: null,
    });
    visualReport.creativeGate = creativeGate;
    await saveReport(visualReport).catch((err) => {
      console.warn(`[atomivid:long-form:produce] ${requestId} — no se pudo actualizar creativeGate pre-render:`, err instanceof Error ? err.message : err);
    });
    console.info(
      `[atomivid:long-form:produce] ${requestId} — gate creativo pre-render: ${creativeGate.verdict} (TRUE_MOTION=${(creativeGate.metrics.trueMotionShare * 100).toFixed(1)}%, apertura=${(creativeGate.metrics.openingTrueMotionShare * 100).toFixed(1)}%, musicDb=${creativeGate.metrics.effectiveMusicDbUnderVoice ?? "n/a"}dB, pistas=${creativeGate.metrics.distinctMusicTrackCount ?? 0})`,
    );
    if (conceptTracker) {
      const cr = conceptTracker.report();
      const top = cr.topConcepts[0];
      console.info(
        `[atomivid:long-form:produce] ${requestId} — diversidad conceptual: distintos=${cr.distinctConcepts}, top=${top ? `${top.concept}:${top.count}(${(top.share * 100).toFixed(1)}%)` : "ninguno"}, consecutivos=${cr.consecutiveConceptRepeats.length}, excesos=${cr.quotaViolations.length}`,
      );
    }
  }

  storageBytes += timeline.audioBuffer.byteLength;
  const audioUpload = await uploadArtifact(`${artifactPrefix}/voice.${timeline.extension}`, timeline.audioBuffer, timeline.mimeType);

  await onProgress?.("rendering");
  // renderMedia() reporta fotogramas de forma síncrona: se encadenan las
  // escrituras de progreso (con throttle) y cualquier fallo (p. ej. el
  // intento perdió su reserva) se relanza al terminar el render.
  let progressChain: Promise<void> = Promise.resolve();
  let progressError: unknown = null;
  let lastReportedFrames = -1;
  let lastReportedAt = 0;
  const renderStartedAt = Date.now();
  // Presentación para YouTube (portada/miniatura): SOLO planes v3 y solo si se eligió al confirmar.
  // Un problema de la portada nunca tumba una producción ya pagada: se renderiza sin ella y se registra.
  const packaging = anchored ? plan.packaging : undefined;
  let opening = packaging?.cover.enabled ? toCoverSpec(packaging.cover) : undefined;
  if (opening) {
    try {
      assertOpeningValid(opening, shotScenes[0]);
    } catch (err) {
      if (!(err instanceof CoverValidationError)) throw err;
      console.warn(`[atomivid:long-form:produce] ${requestId} — portada omitida: ${err.message}`);
      opening = undefined;
    }
  }
  const scenesToRender = coverVideoTail(shotScenes, finalDurationSeconds, holdOutro);
  let hybridResult: HybridTimelineResult | null = null;
  let rawOutputPath: string | null = null;

  if (runtime.render === undefined && runtime.hybridRender !== false) {
    const hybridTempDir = await fs.mkdtemp(path.join(os.tmpdir(), "atomivid-produce-hybrid-"));
    try {
      const hybridOutPath = path.join(os.tmpdir(), `atomivid-longform-hybrid-${requestId}-${Date.now()}.mp4`);
      const narrationLocalPath = path.join(hybridTempDir, `voice.${timeline.extension}`);
      await fs.writeFile(narrationLocalPath, timeline.audioBuffer);

      let hybridAudioInputs: Parameters<typeof renderHybridTimeline>[0]["audio"];
      if (musicTimelinePlan && loadedTrackBuffers.size > 0) {
        const trackPathsById = new Map<string, string>();
        for (const [id, entry] of loadedTrackBuffers.entries()) {
          const p = path.join(hybridTempDir, `track-${id.replace(/[^a-zA-Z0-9_-]/g, "_")}.${entry.extension}`);
          await fs.writeFile(p, entry.buffer);
          trackPathsById.set(id, p);
        }
        const preparedMix = await prepareHybridMixInputs({
          decisions: musicTimelinePlan.decisions,
          trackPathsById,
          narrationPath: narrationLocalPath,
          totalDurationSeconds: finalDurationSeconds,
          profile: effectiveMixProfile,
          narrationGaps,
          extraDramaticSilenceWindows: entertainmentSound?.silenceWindows ?? [],
          shortRepeatCount: musicTimelinePlan.diversity.cooldownViolations,
          workDir: hybridTempDir,
        });
        hybridAudioInputs = preparedMix.audioInputs;
        console.info(
          `[atomivid:long-form:produce] ${requestId} — mezcla híbrida compartida lista: perfil=${effectiveMixProfile.id}, ambience=${preparedMix.ambienceTrackId ?? "none"}, pistasNormalizadas=${preparedMix.bedStats.normalizedTracks}, silenciosDramaticos=${preparedMix.dramaticSilenceWindows.length}`,
        );
      } else if (music) {
        const musicSinglePath = path.join(hybridTempDir, `music.${music.extension}`);
        await fs.writeFile(musicSinglePath, music.audioBuffer);
        hybridAudioInputs = {
          narrationPath: narrationLocalPath,
          musicBedPath: musicSinglePath,
          narrationGaps,
          shortRepeatCount: 0,
        };
      }

      hybridResult = await renderHybridTimeline({
        scenes: scenesToRender,
        durationSeconds: finalDurationSeconds,
        outputPath: hybridOutPath,
        audio: hybridAudioInputs,
        fallbackAudioPath: hybridAudioInputs ? undefined : narrationLocalPath,
        mixProfileId: effectiveMixProfile.id,
        transitionMode: runtime.hybridTransitionMode ?? "fast_cut",
        hasOpening: Boolean(opening),
        renderRemotionSegment: async (seg: HybridSegment) => {
          const relOffset = seg.startSeconds;
          const relDuration = Math.max(0.2, seg.durationSeconds);
          const relScenes = seg.scenes.map((sc) => ({
            ...sc,
            startSeconds: Math.max(0, sc.startSeconds - relOffset),
            endSeconds: Math.max(0.2, sc.endSeconds - relOffset),
          }));
          const relCaptions = captions
            .filter((c) => c.endSeconds > seg.startSeconds && c.startSeconds < seg.endSeconds)
            .map((c) => ({
              ...c,
              startSeconds: Math.max(0, c.startSeconds - relOffset),
              endSeconds: Math.min(relDuration, c.endSeconds - relOffset),
            }))
            .filter((c) => c.endSeconds > c.startSeconds);
          const relGaps = narrationGaps
            .filter((g) => g.endSeconds > seg.startSeconds && g.startSeconds < seg.endSeconds)
            .map((g) => ({
              startSeconds: Math.max(0, g.startSeconds - relOffset),
              endSeconds: Math.min(relDuration, g.endSeconds - relOffset),
            }))
            .filter((g) => g.endSeconds > g.startSeconds);
          return renderLongFormDoc({
            ...(opening && seg.index === 0 ? { opening } : {}),
            audioUrl: audioUpload.url,
            scenes: relScenes,
            captions: relCaptions,
            narrationGaps: relGaps,
            durationSeconds: relDuration,
            encoding: runtime.encoding,
            stageLocalAssets: true,
          });
        },
        onProgress: ({ completedScenes, totalScenes }) => {
          lastReportedFrames = Math.max(lastReportedFrames, completedScenes);
          progressChain = progressChain
            .then(() => onProgress?.("rendering", { completed: completedScenes, total: totalScenes, label: "escenas" }))
            .catch((err) => {
              progressError = progressError ?? err;
            });
        },
      });
      rawOutputPath = hybridResult.outputPath;
      console.info(
        `[atomivid:long-form:produce] ${requestId} — ensamblador híbrido OK: perfil=${hybridResult.profile.id}, tramos=${hybridResult.segmentCount}, ffmpeg=${hybridResult.ffmpegSceneCount}, remotion=${hybridResult.remotionSceneCount} (${(hybridResult.ffmpegShare * 100).toFixed(1)}% FFmpeg), maxVideoKbps=${hybridResult.bitrateBudget.maxVideoKbps}, audioAudit=${hybridResult.audioAudit?.passed ?? "n/a"}`,
      );
    } catch (err) {
      hybridResult = null;
      console.warn(
        `[atomivid:long-form:produce] ${requestId} — ensamblador híbrido falló, fallback seguro a Remotion puro:`,
        redactSignedUrl(err instanceof Error ? err.message : String(err)),
      );
    } finally {
      await fs.rm(hybridTempDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  if (!rawOutputPath) {
    rawOutputPath = await (runtime.render ?? renderLongFormDoc)({
      ...(opening ? { opening } : {}),
      audioUrl: audioUpload.url,
      musicUrl: resolvedSoundCues && resolvedSoundCues.length > 0 ? undefined : musicUrl,
      soundCues: resolvedSoundCues && resolvedSoundCues.length > 0 ? resolvedSoundCues : undefined,
      scenes: scenesToRender,
      captions,
      narrationGaps,
      durationSeconds: finalDurationSeconds,
      encoding: runtime.encoding,
      ...(runtime.render === undefined ? { stageLocalAssets: true } : {}),
      onFrameProgress: ({ renderedFrames, totalFrames }) => {
        const now = Date.now();
        const step = Math.max(1, Math.floor(totalFrames / 50));
        if (renderedFrames < totalFrames && renderedFrames - lastReportedFrames < step && now - lastReportedAt < 20_000) return;
        lastReportedFrames = renderedFrames;
        lastReportedAt = now;
        progressChain = progressChain
          .then(() => onProgress?.("rendering", { completed: renderedFrames, total: totalFrames, label: "fotogramas" }))
          .catch((err) => {
            progressError = progressError ?? err;
          });
      },
    });
  }
  await progressChain;
  if (progressError) throw progressError;
  const renderMs = Date.now() - renderStartedAt;

  let outputPath = rawOutputPath;
  // Mastering, subtitle muxing, and resumable upload of a 30-min file can each run for many minutes.
  // Keep stage strictly on `rendering` (required by video_requests_long_form_stage_check) while pulsing
  // descriptive post-render heartbeat labels so the app never mistakes active work for a stall.
  let postRenderLabel = "masterización de audio";
  const postRenderUnits = () => ({ completed: Math.max(lastReportedFrames, 1), total: Math.max(lastReportedFrames, 1), label: postRenderLabel });
  await onProgress?.("rendering", postRenderUnits());
  const keepAlive = () =>
    withHeartbeat(() => onProgress?.("rendering", postRenderUnits()));
  try {
    let measuredLufs: number | null = null;
    let measuredTruePeak: number | null = null;
    if (hybridResult?.audioAudit && hybridResult.stemMeasurements) {
      // El ensamblador híbrido ya aplicó mezcla 5 buses Perfil B + 2-pass loudnorm (TP <= -1.5 dBTP).
      measuredLufs = hybridResult.stemMeasurements.masterIntegratedLufs;
      measuredTruePeak = hybridResult.stemMeasurements.masterTruePeakDbtp;
      console.log(
        "[atomivid:long-form:produce] masterización 5 buses Perfil B ya aplicada",
        JSON.stringify({ requestId, profile: hybridResult.profile.id, measurements: hybridResult.stemMeasurements, audit: hybridResult.audioAudit }),
      );
    } else {
      const masteredPath = rawOutputPath.replace(/\.mp4$/, ".mastered.mp4");
      const mastering = await keepAlive()(() => masterLongFormAudio(rawOutputPath, masteredPath));
      outputPath = masteredPath;
      measuredLufs = mastering.after.integratedLufs;
      measuredTruePeak = mastering.after.truePeakDbtp;
      console.log("[atomivid:long-form:produce] masterización de loudness", JSON.stringify({ requestId, target: LOUDNESS_TARGET, ...mastering }));
    }
    if (entertainmentMode) {
      const audioAudit = await keepAlive()(() =>
        verifyFinalMp4Soundtrack(outputPath, narrationGaps, entertainmentSound?.silenceWindows ?? [], {
          minGapAudibleDb: ENTERTAINMENT_MODE_TARGETS.minMusicGapAudibleDb,
          maxUnintendedSilenceSeconds: ENTERTAINMENT_MODE_TARGETS.maxUnintendedSilenceSeconds,
        }),
      );
      console.info(
        `[atomivid:long-form:produce] ${requestId} — auditoría audio MP4 final: status=${audioAudit.status}, overall=${audioAudit.overallMeanDb ?? "n/a"}dBFS, gap=${audioAudit.gapMeanDb ?? "n/a"}dBFS (${audioAudit.sampledGapCount} pausas), silencioNoIntencional=${audioAudit.unintendedSilenceSeconds ?? "n/a"}s`,
      );
      creativeGate =
        hybridResult?.audioAudit && hybridResult.stemMeasurements
          ? computeCreativeGate({
              integratedLufs: measuredLufs,
              truePeakDbtp: measuredTruePeak,
              measuredMusicGapDb: audioAudit.gapMeanDb,
              unintendedSilenceSeconds: audioAudit.unintendedSilenceSeconds,
              usedHybridPerfilB: true,
              measuredVoiceOverMusicSeparationDb: hybridResult.audioAudit.voiceOverMusicSeparationDb,
              musicPauseJumpDb: hybridResult.audioAudit.musicPauseJumpDb,
            })
          : (() => {
              const mastering = { after: { integratedLufs: measuredLufs, truePeakDbtp: measuredTruePeak } };
              return computeCreativeGate({
                integratedLufs: mastering.after.integratedLufs,
                truePeakDbtp: mastering.after.truePeakDbtp,
                measuredMusicGapDb: audioAudit.gapMeanDb,
                unintendedSilenceSeconds: audioAudit.unintendedSilenceSeconds,
              });
            })();
      visualReport.creativeGate = creativeGate;
      await saveReport(visualReport).catch((err) => {
        console.warn(`[atomivid:long-form:produce] ${requestId} — no se pudo actualizar creativeGate post-master:`, err instanceof Error ? err.message : err);
      });
      if (!audioAudit.audible) {
        console.warn(`[atomivid:long-form:produce] ${requestId} — BLOQUEO CREATIVO DE AUDIO EN MP4 FINAL: ${audioAudit.reasons.join(" | ")}`);
      }
    }
  } catch (err) {
    console.warn(
      `[atomivid:long-form:produce] ${requestId} — no se pudo masterizar el loudness (¿falta ffmpeg?), se sube sin normalizar:`,
      err instanceof Error ? err.message : err,
    );
  }
  postRenderLabel = "subtítulos";
  await onProgress?.("rendering", postRenderUnits());

  // El render quema los subtítulos en la imagen y no deja pista ni archivo.
  // Se muxan aquí (copia de video y audio) y el SRT se sube junto al MP4.
  // Un archivo que no es un MP4 legible — las pruebas escriben bytes falsos,
  // igual que cuando falta ffmpeg para masterizar — no tumba la entrega.
  // Si el MP4 sí se lee y los cues no son válidos o el mux deja tracks: 0,
  // attachLongFormSubtitles lanza y no se publica un video sin subtítulos.
  let subtitleSidecar: { directory: string; sidecarPath: string } | null = null;
  const media = await probeOutput(outputPath).catch(() => null);
  // Cierre en falso imposible: un MP4 legible que no dura lo compuesto no se sube ni se marca completado.
  // (Uno ilegible lo rechaza finalizeLongFormOutput con su propio ffprobe.)
  const durationMismatch = media?.videoCodec ? renderedDurationMismatch(media.durationSeconds, finalDurationSeconds) : null;
  if (durationMismatch) {
    // Same retention rule as a failed delivery: a copy for the admin when LONG_FORM_OUTPUT_KEEP_DIR is set.
    if (outputDeps.keepDir) {
      await fs.mkdir(outputDeps.keepDir, { recursive: true }).then(() => fs.copyFile(outputPath, path.join(outputDeps.keepDir as string, `${requestId}-duration-mismatch.mp4`))).catch(() => {});
    }
    if (outputPath !== rawOutputPath) await fs.unlink(rawOutputPath).catch(() => {});
    await fs.unlink(outputPath).catch(() => {});
    throw new LongFormRenderedDurationError(durationMismatch.measuredSeconds, durationMismatch.composedSeconds);
  }
  if (media?.videoCodec && media.durationSeconds > 0) {
    const attached = await keepAlive()(() => attachLongFormSubtitles({
      videoPath: outputPath,
      captions,
      durationSeconds: media.durationSeconds,
      language,
    }));
    if (attached.videoPath !== outputPath && outputPath !== rawOutputPath) await fs.unlink(outputPath).catch(() => {});
    outputPath = attached.videoPath;
    subtitleSidecar = { directory: attached.directory, sidecarPath: attached.sidecarPath };
  } else {
    console.warn(`[atomivid:long-form:produce] ${requestId} — MP4 sin lectura de medios; no se muxó la pista de subtítulos`);
  }
  postRenderLabel = "subida final";
  await onProgress?.("rendering", postRenderUnits());

  // Entrega idempotente (output-finalize.ts): preflight de tamaño con el
  // archivo YA renderizado, subida reanudable con reintentos del MISMO
  // archivo, salida canónica por solicitud y estado durable. Un fallo aquí
  // nunca vuelve a renderizar ni llama a proveedores; el archivo se
  // conserva (LONG_FORM_OUTPUT_KEEP_DIR) y el cliente ve un mensaje seguro.
  if (outputPath !== rawOutputPath) await fs.unlink(rawOutputPath).catch(() => {});
  let subtitlePath: string | undefined;
  if (subtitleSidecar) {
    const buffer = await fs.readFile(subtitleSidecar.sidecarPath);
    subtitlePath = (await uploadArtifact(canonicalSubtitlePath(requestId, language), buffer, "application/x-subrip")).path;
    storageBytes += buffer.byteLength;
  }
  const { videoPath, state: outputState } = await keepAlive()(() => finalizeLongFormOutput(
    { requestId, attempt: runtime.attempt ?? null, filePath: outputPath, profile: runtime.encoding },
    outputDeps,
  ));
  storageBytes += outputState.delivered?.bytes ?? 0;
  await fs.unlink(outputPath).catch(() => {});
  if (subtitleSidecar) await fs.rm(subtitleSidecar.directory, { recursive: true, force: true }).catch(() => {});

  // Miniatura de YouTube (opcional, independiente de la portada): la imagen de la primera escena con su
  // reencuadre + el título. Un fallo aquí nunca afecta al video ya entregado.
  let thumbnailPath: string | undefined;
  const first = shotScenes[0] as import("../../../../remotion/LongFormDoc").LongFormShotScene | undefined;
  if (packaging?.thumbnail.enabled && first?.asset.kind === "media") {
    try {
      const jpg = await (runtime.renderThumbnail ?? renderLongFormThumbnail)({
        background: { mediaType: first.asset.mediaType, url: first.asset.url, look: first.direction?.look, mediaStartSeconds: first.direction?.mediaStartSeconds },
        cover: toCoverSpec(packaging.thumbnail),
        provenanceLabel: provenanceLabel(first.provenance),
      });
      const buffer = await fs.readFile(jpg);
      thumbnailPath = (await uploadArtifact(canonicalThumbnailPath(requestId), buffer, "image/jpeg")).path;
      storageBytes += buffer.byteLength;
      await fs.unlink(jpg).catch(() => {});
    } catch (err) {
      console.warn(`[atomivid:long-form:produce] ${requestId} — no se pudo generar la miniatura:`, err instanceof Error ? err.message : err);
    }
  }

  // T-VIDEO-GO-20261122: título, descripción y capítulos para YouTube desde los tiempos REALES medidos de la
  // narración. Texto derivado, gratuito y opcional: un fallo aquí nunca afecta al video ya entregado.
  try {
    const meta = youtubeMetadata({ topic, language, beats: timeline.beats.map((b) => ({ text: b.narration, startSeconds: b.startTargetSec, endSeconds: b.endTargetSec })) });
    const buffer = Buffer.from(JSON.stringify(meta, null, 2));
    await uploadArtifact(youtubeMetadataPath(requestId), buffer, "application/json");
    storageBytes += buffer.byteLength;
  } catch (err) {
    console.warn(`[atomivid:long-form:produce] ${requestId} — no se pudieron guardar los datos para YouTube:`, err instanceof Error ? err.message : err);
  }

  console.log(
    "[atomivid:long-form:produce] terminado",
    JSON.stringify({ requestId, strategy: plan.strategy, shotCount: shotScenes.length, durationSeconds: finalDurationSeconds, spentUsd, deviations, budget: budget.snapshot().used }),
  );

  if (runtime.recordCosts !== false) {
    // Mismo registro de costos que Reel/Avatar (generation_costs) — un
    // fallo aquí nunca tumba un video que sí se generó.
    await recordVideoGeneration(supabase, requestId, {
      voiceProvider: resolvedProviders.voiceProvider.name,
      voiceCharacters: fullNarrationText.length,
      footageProvider: resolvedProviders.footageProvider.name,
      footageCount,
      musicProvider: music ? resolvedProviders.musicProvider.name : "none",
      musicTrack: music?.track
        ? { id: music.track.trackId, title: music.track.title, author: music.track.author, license: music.track.license, sourceUrl: music.track.sourceUrl }
        : null,
      musicFallbackReason,
      videoDurationSeconds: finalDurationSeconds,
      renderMs,
      storageBytes,
      // Costo REAL del video: incluye lo pagado en un intento anterior y
      // reutilizado aquí (antes solo contaba el gasto nuevo de este intento).
      creativeLayer: {
        imageProvider: aiImageCostUsd > 0 ? resolvedProviders.imageProvider.name : undefined,
        imageCostUsd: aiImageCostUsd,
        premiumVideoProvider: aiVideoClipsUsed > 0 ? (videoProvider?.name ?? "veo") : undefined,
        premiumVideoClipCount: aiVideoClipsUsed,
        premiumVideoCostUsd: aiVideoCostUsd,
      },
    })
      .then(() => markOutputCostsRecorded(outputState, outputDeps))
      .catch((err) => {
        console.warn(`[atomivid:long-form:produce] No se pudo registrar el costo de ${requestId}:`, err);
      });
  }

  return { videoPath, deviations, spentUsd, reconciled: false, output: outputState, thumbnailPath, subtitlePath, ...(creativeGate ? { creativeGate } : {}) };
}

/** Mismo patrón que generate-video.ts (Shorts): sube al bucket privado y firma una URL de corta duración para que este mismo proceso (Remotion) pueda leerla. */
async function uploadToStorage(
  supabase: SupabaseClient,
  objectPath: string,
  buffer: Buffer,
  contentType: string,
): Promise<{ path: string; url: string }> {
  const { error } = await supabase.storage.from(STORAGE_BUCKET).upload(objectPath, buffer, { contentType, upsert: true });
  if (error) throw new Error(`No se pudo subir ${objectPath}: ${error.message}`);

  const { data, error: signError } = await supabase.storage
    .from(STORAGE_BUCKET)
    .createSignedUrl(objectPath, ASSET_SIGNED_URL_TTL_SECONDS);
  if (signError || !data) throw new Error(`No se pudo firmar la URL de ${objectPath}: ${signError?.message ?? "desconocido"}`);

  return { path: objectPath, url: data.signedUrl };
}

/** Escenas v3 listas para renderizar: límites alineados a la voz, dirección, procedencia y carencias visibles. */
export function directAnchoredScenes(
  scenes: LongFormShotScene[],
  executions: Pick<ShotExecution, "assetMeta">[],
  words: { startSeconds: number; endSeconds: number }[],
  /** v4: cámara y tratamiento decididos por el Cinematic Director (los mismos que mide el QA). */
  cinematic?: { camera: SceneDirection["camera"]; look?: SceneDirection["look"]; document?: SceneDirection["document"]; provenance?: string }[],
): LongFormShotScene[] {
  if (scenes.length === 0) return scenes;
  const bounds = snapSceneBoundaries([...scenes.map((s) => s.startSeconds), scenes[scenes.length - 1].endSeconds], words);
  const directions = defaultDirections(
    scenes.map((s, i) => ({
      kind: s.asset.kind === "media" ? s.asset.mediaType : "graphic",
      provenance: executions[i]?.assetMeta?.provenance?.kind,
    })),
  );
  return scenes.map((scene, i) => {
    const gap = executions[i]?.assetMeta?.gap;
    return {
      ...scene,
      startSeconds: bounds[i],
      endSeconds: bounds[i + 1],
      direction: cinematic?.[i] ? { ...directions[i], camera: cinematic[i].camera, ...(cinematic[i].look ? { look: cinematic[i].look } : {}), ...(cinematic[i].document ? { document: cinematic[i].document } : {}) } : directions[i],
      // v4: un video IA sin metadatos también se rotula "Recreación IA" (la decisión del Director lo sabe).
      provenance: executions[i]?.assetMeta?.provenance?.kind ?? (cinematic?.[i]?.provenance === "ai_recreation" ? "ai_recreation" : undefined),
      // v4: crédito visible del recurso verificado (CC BY lo exige) → SceneLabels.
      ...(cinematic && executions[i]?.assetMeta?.provenance?.credit ? { creditText: executions[i].assetMeta!.provenance!.credit } : {}),
      pending: gap ? `carencia de material pertinente: ${gap.reason}` : undefined,
    };
  });
}

/**
 * La última escena cubre la cola del video (VIDEO_TAIL_SECONDS tras la última palabra). Las escenas se planifican hasta el
 * final de la voz; sin esto quedaban ~0,5 s sin imagen al final y, por redondeo binario (p. ej. 474.27200000000005 − 473.772),
 * el preflight del render rechazaba el documental entero DESPUÉS de pagar voz e imágenes (ensayo R8).
 */
export function coverVideoTail<T extends { endSeconds: number }>(scenes: T[], durationSeconds: number, holdOutro = false): (T & { holdFromSeconds?: number })[] {
  if (scenes.length === 0) return scenes;
  const last = scenes[scenes.length - 1];
  if (last.endSeconds >= durationSeconds) return scenes;
  return [...scenes.slice(0, -1), { ...last, endSeconds: durationSeconds, ...(holdOutro ? { holdFromSeconds: last.endSeconds } : {}) }];
}

/** Proyecto(s) del ledger del guion/investigación de este pedido (documentary_script_jobs.request_id = video_requests.id). */
async function defaultScriptScopes(supabase: SupabaseClient, requestId: string): Promise<string[]> {
  if (typeof (supabase as { from?: unknown }).from !== "function") return [];
  const { data, error } = await supabase.from("documentary_script_jobs").select("user_id,input").eq("request_id", requestId).maybeSingle();
  if (error) throw new Error(`No se pudo leer el gasto del guion de este pedido (${error.message}); no se inicia sin presupuesto total.`);
  if (!data) return [];
  const { documentaryLedgerScopeFor } = await import("./script-jobs");
  const scope = documentaryLedgerScopeFor(data as { user_id: string; input: unknown });
  if (!scope) throw new Error("El guion de este pedido no permite localizar su gasto en el ledger; no se inicia sin presupuesto total.");
  return [scope];
}

export { LONG_FORM_RENDER_JOB_TIMEOUT_MIN };
const renderCeilingUsd = longFormRenderCeilingUsd;
