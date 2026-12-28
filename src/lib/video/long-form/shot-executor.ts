import { SupplyUnavailableError } from "@/lib/supply/policy";
import { JobEnvelopeExhaustedError, JobEnvelopeMismatchError } from "@/lib/supply/job";
/**
 * Ejecución de UN shot ya asignado (allocateShotTypes) en la ruta de
 * producto de Long Form — con reuso durable, presupuesto confirmado y
 * fallback acotado:
 *
 * - Todo asset ya resuelto en un intento anterior se REUTILIZA
 *   (durable-shot-assets.ts), nunca se vuelve a pagar.
 * - Toda llamada pagada NUEVA reserva antes en el presupuesto durable
 *   (production-budget.ts); sin reserva → fallback, nunca gasto extra.
 * - Un STARTED huérfano (costo incierto) nunca se regenera.
 * - Fallback: video IA → imagen IA de referencia con movimiento; imagen IA
 *   → archivo real; archivo (consulta alternativa) → tarjeta de texto REAL.
 *   Nunca un fixture, nunca un tipo más caro que lo asignado.
 */
import type { FootageProvider, GenerativeAsset, ImageGenerationRequest, ImageProvider, VideoProvider } from "@/lib/providers/types";
import { guardPaidCall, type LedgerStore } from "@/lib/paid-calls/gate";
import { PaidResultUnavailableError } from "@/lib/paid-calls/errors";
import { supplyGuardRequired } from "@/lib/supply/server";
import { memoryLedgerStore, ReconciliationRequiredError, SubmissionInFlightError } from "@/lib/production-intelligence/ledger";
import { GenerativeProviderError } from "@/lib/providers/types";
import { validateVisualAssetBuffer } from "../visual-asset-validation";
import type { ResolvedShotAsset } from "./asset-resolver";
import { resolveAiVideoForShot } from "./ai-video-resolver";
import { recordAiVideoSpend, type AiVideoCostConfig, type AiVideoLedgerState } from "./ai-video-cost-guard";
import type { AssetProvenance, AssetSelectionTrace, ShotAssetKind, ShotAssetStore } from "./durable-shot-assets";
import { contentIdentity, type DocumentAssetRegistry, type AssetIdentity } from "./asset-identity";
import { selectStockForShot, type StockSelectionDeps } from "./stock-selection";
import { contractForVisual, creditFor, type VerifiedAssetRegistry } from "./verified-assets";
import { clip, salientFact } from "./scene-anchoring";
import type { ProductionBudget } from "./production-budget";
import type { AllocatedShot, GenerativeUnitCosts } from "./production-plan";
import { documentaryImagePrompt, requiresEvidence, requiresIdentity, textCardForShot } from "./visual-intents";
import { recreationEligible } from "./image-priority";
import { RecraftStyleMissingError } from "@/lib/video/recraft-reel";
import { checkGeneratedImage, type GeneratedImageQc } from "./generated-image-qc";
import { buildNichePhotographyPrompt } from "./niche-profiles";

/** Regenerations of one scene after an automatic-check rejection (each from the plan's regeneration reserve). */
export const MAX_QC_REGENERATIONS = 1;
import type { ShotType } from "./types";

/** Rechazos de imagen con costo conocido CERO (el proveedor no generó nada). */
const NO_CHARGE_IMAGE_REASONS = new Set<GenerativeProviderError["reason"]>([
  "moderation_rejected",
  "invalid_request",
  "not_configured",
  "authentication_error",
  "budget_exceeded",
  "quota_exceeded",
  "rate_limited",
  "contract_unverified",
]);

/**
 * Image provider chosen by the creator FOR THIS VIDEO (today: Recraft via fal.ai) with its style. Its presence makes
 * AI images strict: the shot never falls back to stock, a text card or another provider when the chosen provider
 * fails — production stops with a clear, recoverable message (ChosenImageProviderError). A request id recorded in
 * the ledger is RESUMED (never resubmitted); a refusal with known zero charge may be retried on a later attempt.
 */
export type ImageStyleContext = {
  /** Style for the next image: the persisted style_id once known, else the creator's reference images. */
  current(): NonNullable<ImageGenerationRequest["style"]>;
  /** Creator's own note, appended to every prompt (their words only; no house aesthetic). */
  styleNote: string | null;
  /** Persists the style_id the provider created, BEFORE the next image is requested. */
  adopt(styleId: string): Promise<void>;
  /** The provider created the style but returned no style_id (optional in fal's schema): apply the video's policy. */
  missing(providerJobId: string | undefined): Promise<void>;
};

/**
 * The per-video style context: references until the first image creates the style, then ONLY that style_id. If the
 * created style_id cannot be persisted the context is poisoned: no further image may be requested in this attempt
 * (it would create a second, different style). The next attempt reads the stored state again.
 */
export function createImageStyleContext(choice: { styleId: string | null; referenceImageUrls: string[]; match: "precise" | "flexible" | null;
  styleNote: string | null; onStyleId: (styleId: string) => Promise<void>;
  /** "stop" (default) or "same_references" when fal returns no style_id (recraft-reel.ts). */
  onMissingStyleId?: "stop" | "same_references";
  /** Durable marker of an earlier attempt: a style was created without style_id under the "stop" policy. */
  styleMissing?: boolean;
  /** Persists that marker (before this call returns, no other image may be requested). */
  onStyleMissing?: (providerJobId: string | undefined) => Promise<void> }): ImageStyleContext {
  let styleId = choice.styleId;
  let poisoned = false;
  let blocked = choice.styleMissing === true && !choice.styleId && choice.onMissingStyleId !== "same_references";
  const match = choice.match ? { match: choice.match } : {};
  return {
    current() {
      if (poisoned) throw new ChosenImageProviderError("style", "no se pudo guardar el estilo creado para este video", true);
      if (blocked) throw new RecraftStyleMissingError();
      return styleId ? { styleId, ...match } : { referenceImageUrls: choice.referenceImageUrls, ...match };
    },
    async missing(providerJobId) {
      if (styleId || choice.onMissingStyleId === "same_references") return;
      try { await choice.onStyleMissing?.(providerJobId); } catch (err) { poisoned = true; throw err; }
      blocked = true;
    },
    styleNote: choice.styleNote,
    async adopt(id) {
      if (styleId) return;
      try { await choice.onStyleId(id); } catch (err) { poisoned = true; throw err; }
      styleId = id;
    },
  };
}

/**
 * The creator chose a provider WITHOUT a per-video style (FLUX): same strict contract (no fallback, request id resumed,
 * zero-charge refusals retried on a later attempt), with no style to create, adopt or lose.
 */
export function createFixedProviderContext(): ImageStyleContext {
  return { current: () => ({}), styleNote: null, async adopt() { /* no style */ }, async missing() { /* no style */ } };
}

/** Customer-facing name of a chosen image provider. */
export const chosenProviderLabel = (name: string) => (name === "flux" ? "FLUX" : "Recraft");

/** Customer-safe stop of a production whose chosen image provider could not deliver an image. */
export class ChosenImageProviderError extends Error {
  readonly customerMessage: string;
  constructor(readonly shotId: string, readonly reason: string, readonly paidUncertain: boolean, readonly resumable = false,
    /** false when retrying cannot clear the cause (e.g. the confirmed image budget is used up): support reviews it. */
    readonly retryable = true, readonly providerLabel = "Recraft") {
    const customer = !retryable
      ? `La producción se detuvo: ${reason}. Reintentar no lo resuelve; tus avances y lo ya pagado se conservan y soporte revisa el caso. No se sustituyó ninguna imagen.`
      : resumable
      ? `${providerLabel} no terminó a tiempo una imagen (${reason}). Se detuvo la producción; al reintentar se recupera la misma imagen sin reenviarla ni volver a cobrarla. Tus avances se conservan.`
      : paidUncertain
        ? `No se pudo confirmar una imagen de ${providerLabel} (${reason}). Se detuvo la producción sin reenviar ni volver a cobrar esa imagen; tus avances se conservan y el cobro se revisa antes de continuar.`
        : `No se pudo generar una imagen de ${providerLabel} (${reason}). Se detuvo la producción sin sustituir imágenes; tus avances se conservan y puedes reintentar cuando se resuelva.`;
    super(customer);
    this.name = "ChosenImageProviderError";
    this.customerMessage = customer;
  }
}

/** Same set the paid-call gate settles as REFUNDED (rejected_final): the only provably unbilled refusals. */
const CHOSEN_PROVIDER_NO_CHARGE_REASONS = new Set<GenerativeProviderError["reason"]>([
  "moderation_rejected", "budget_exceeded", "not_configured", "invalid_request", "contract_unverified", "authentication_error", "quota_exceeded",
]);

export type ShotExecutionDeps = {
  /**
   * Puerta de llamadas pagadas (PI V2 B1, RB-01): `pi_paid_operations`. produce.ts pasa la real
   * (Supabase). Si falta, se usa una en memoria POR OBJETO deps (solo válida dentro del proceso;
   * pensada para pruebas): nunca es un sustituto del ledger durable en producción.
   */
  ledger?: LedgerStore;
  topic: string;
  footageProvider: FootageProvider;
  imageProvider: ImageProvider;
  /** Present when the creator chose the image provider for this video (Recraft: styled; FLUX: createFixedProviderContext): strict AI images. */
  imageStyle?: ImageStyleContext;
  /** Test seam: pixel statistics for the automatic image check (default: sharp). */
  imageStats?: (buffer: Buffer) => Promise<{ stdev: number[] } | null>;
  /** Ya envuelto con wrapDurableVideoProvider (reuso/reanudación/reserva de presupuesto por envío). */
  videoProvider?: VideoProvider;
  store: ShotAssetStore;
  budget: ProductionBudget;
  units: GenerativeUnitCosts;
  /** Conservative image price checked against the production hard cap (defaults to units.imageUsd). */
  conservativeImageUsd?: number;
  aiVideoCostConfig: AiVideoCostConfig;
  totalDurationSec: number;
  requireReal: boolean;
  metadata?: Record<string, string>;
  /**
   * Recuperación (P0 2026-09-25): CERO llamadas a proveedores — solo se
   * reutilizan registros COMPLETED durables. Nunca reserva presupuesto ni
   * escribe STARTED; un COMPLETED ilegible aborta (ShotReplayError) en vez
   * de degradar en silencio a otro material.
   */
  replayOnly?: boolean;
  /**
   * Planes v3+: selección por pertinencia + identidad de contenido en todo
   * el documental (stock-selection.ts, asset-identity.ts), procedencia en
   * cada registro y tarjetas ancladas a la narración. Ausente = v1/v2 sin
   * cambios.
   */
  visualPipeline?: "anchored_v1";
  /** Registro de identidad del documental — obligatorio con visualPipeline. */
  registry?: DocumentAssetRegistry;
  /** Inyectable en pruebas (evita ffmpeg/sharp). */
  identify?: (buffer: Buffer, mediaType: "image" | "video") => Promise<Pick<AssetIdentity, "sha256" | "dhash" | "dhashUnavailable">>;
  /** Verificador de vínculos de entidad del servidor (archivo de confianza). Ausente hoy: ningún recurso queda vinculado a una persona. */
  verifyEntityLink?: StockSelectionDeps["verifyEntityLink"];
  /** Verificador de pruebas del servidor. Ausente hoy: ninguna escena EVIDENCE se ocupa con material sin prueba. */
  verifyEvidenceLink?: StockSelectionDeps["verifyEvidenceLink"];
  /**
   * v4: registro de recursos verificados del servidor (curados o licenciados).
   * Ofrece sus recursos a las escenas de identidad/prueba que les corresponden y
   * es la fuente de los vínculos. Nunca lo crea un proveedor ni un modelo.
   */
  verifiedAssets?: VerifiedAssetRegistry;
  /** V6: Biblia Visual del documental (paleta, luz, óptica, restricciones anti-cliché). */
  visualBible?: import("./niche-profiles").DocumentaryVisualBible;
  /** V6: tono emocional por beatId para modular dirección de fotografía. */
  beatEmotionalTone?: Record<string, string>;
  /** Explicit single-request owner-authorized Recraft V4 gap fill for unverified recreation-eligible scenes. */
  gapFill?: {
    reserve(shotId: string): Promise<boolean>;
    release(shotId: string): Promise<void>;
    styleId?: string;
    shouldReplace?(shotId: string): boolean;
  };
  /** V6: revisión visual multimodal sobre píxeles (aprobación automática siempre desactivada). */
  visionReview?: import("./vision-curation-bridge").PipelineVisionReviewer;
  /**
   * When true, an uncertain provider outcome (SubmissionInFlightError / ReconciliationRequiredError)
   * keeps the ledger row isolated and counted in the budget (NEVER resent) and degrades the shot
   * to unavailable/card instead of aborting the whole documentary. Default false (fail closed).
   */
  allowFallbackOnUncertain?: boolean;
  /**
   * Modo Entretenimiento V6: solicita video real en movimiento primero (Pexels Video)
   * también para planos `stock_image`/`ken_burns_image` que no sean retratos ni evidencia documental.
   * Default false para conservar replays/planes legacy.
   */
  preferVideoForStock?: boolean;
  /** Memoria global de conceptos específicos y rotación de cámara/luz (anti-cliché). */
  conceptTracker?: import("./visual-uniqueness-guard").DocumentConceptTracker;
  /** Índice secuencial de la escena para rotar consultas de stock diversificadas. */
  shotIndex?: number;
};

/** Qué recurso ocupa la escena y por qué (insumo del informe previo al render). */
export type ShotAssetMeta = {
  objectPath?: string;
  identity?: AssetIdentity;
  provenance?: AssetProvenance;
  selection?: AssetSelectionTrace;
  /** Carencia registrada: no había material pertinente y único (la escena quedó como tarjeta). */
  gap?: { reason: string; queries?: string[]; rejected?: AssetSelectionTrace["rejected"] };
};

/** Duración extra que debe tener un clip de archivo sobre su escena (alineación a la voz + cola de fundido). */
export const STOCK_CLIP_MARGIN_SEC = 1.2;

const PEXELS_LICENSE = "Pexels License (uso libre, atribución no obligatoria) — https://www.pexels.com/license/";

export class ShotReplayError extends Error {
  constructor(readonly shotId: string, reason: string) {
    super(`Recuperación abortada en ${shotId}: ${reason} — no se llama a ningún proveedor.`);
    this.name = "ShotReplayError";
  }
}

export type ShotExecution = {
  shotId: string;
  asset: ResolvedShotAsset;
  executedType: ShotType;
  costUsd: number;
  bufferBytes: number;
  providerUsed: string;
  reused: boolean;
  /** Costo real atribuible al video (incluye lo pagado en un intento anterior y reutilizado). */
  attributedCostUsd: number;
  /** Presente si el shot terminó con un tipo distinto del asignado. */
  deviation?: { planned: ShotType; executed: ShotType; reason: string };
  aiVideoLedger: AiVideoLedgerState;
  assetMeta?: ShotAssetMeta;
};

type MediaOutcome = {
  url: string;
  mediaType: "image" | "video";
  costUsd: number;
  bytes: number;
  provider: string;
  reused: boolean;
  priorCostUsd?: number;
  meta?: ShotAssetMeta;
};

type GapOutcome = { gap: NonNullable<ShotAssetMeta["gap"]> };

async function reuseCompleted(deps: ShotExecutionDeps, shotId: string, kind: ShotAssetKind): Promise<MediaOutcome | null> {
  const record = await deps.store.read(shotId, kind);
  if (record?.status !== "COMPLETED" || !record.objectPath) return null;
  try {
    const url = await deps.store.signedUrl(record.objectPath);
    if (record.identity) deps.registry?.register(shotId, record.identity);
    return {
      url,
      mediaType: record.mediaType ?? "image",
      costUsd: 0,
      bytes: 0,
      provider: record.provider ?? "cache",
      reused: true,
      priorCostUsd: record.costUsd ?? 0,
      meta: { objectPath: record.objectPath, identity: record.identity, provenance: record.provenance, selection: record.selection },
    };
  } catch (err) {
    if (err instanceof SupplyUnavailableError) throw err;
    if (deps.replayOnly) throw new ShotReplayError(shotId, `el asset ${kind} COMPLETED no se pudo leer (${err instanceof Error ? err.message : String(err)})`);
    return null;
  }
}

/**
 * Returns false when a cached stock record represents a curated/IDENTITY/EVIDENCE
 * asset whose approval was revoked, whose credit changed, or whose SHA-256 changed.
 * Shared by resolveStockAnchored and registry seeding in produce.ts.
 */
export function isCachedStockStillValid(
  record: Pick<import("./durable-shot-assets").ShotAssetRecord, "provenance" | "selection" | "identity">,
  visual: import("./visual-intents").BeatVisual | undefined,
  verifiedAssets: VerifiedAssetRegistry | undefined,
): boolean {
  const isCuratedRecord =
    record.provenance?.kind === "archival_documentary" ||
    Boolean(record.selection?.entityLink) ||
    Boolean(record.selection?.evidenceLink);
  const needsCurated = Boolean(visual && (requiresIdentity(visual) || requiresEvidence(visual)));
  if (!isCuratedRecord && !needsCurated) return true;
  if (!verifiedAssets || !visual) return false;
  const cachedPageUrl = record.provenance?.pageUrl;
  const cachedCredit = record.provenance?.credit ?? "";
  const cachedSha = record.identity?.sha256;
  return verifiedAssets.recordsFor(visual).some((rec) => {
    if (rec.sourceUrl !== cachedPageUrl) return false;
    if (rec.contentSha256 && (!cachedSha || rec.contentSha256.toLowerCase() !== cachedSha.toLowerCase())) return false;
    if ((creditFor(rec) ?? "") !== cachedCredit) return false;
    return true;
  });
}

/**
 * Returns false when a cached ai_image belongs to the explicit legacy oval
 * replacement set and was not yet regenerated with the authorized full-bleed styleId.
 */
export function isCachedAiImageStillValid(
  record: Pick<import("./durable-shot-assets").ShotAssetRecord, "styleId">,
  shotId: string,
  gapFill?: Pick<NonNullable<ShotExecutionDeps["gapFill"]>, "styleId" | "shouldReplace">,
): boolean {
  if (!gapFill?.styleId || !gapFill.shouldReplace?.(shotId)) return true;
  return record.styleId === gapFill.styleId;
}

async function persistMedia(
  deps: ShotExecutionDeps,
  shotId: string,
  kind: ShotAssetKind,
  buffer: Buffer,
  contentType: string,
  extension: string,
  mediaType: "image" | "video",
  provider: string,
  costUsd: number,
  extra: { identity?: AssetIdentity; provenance?: AssetProvenance; selection?: AssetSelectionTrace; styleId?: string } = {},
): Promise<string> {
  const objectPath = deps.store.objectPathFor(shotId, kind, extension);
  await deps.store.putObject(objectPath, buffer, contentType);
  await deps.store.write({
    shotId,
    kind,
    status: "COMPLETED",
    objectPath,
    contentType,
    mediaType,
    costUsd,
    provider,
    bytes: buffer.byteLength,
    updatedAtIso: new Date().toISOString(),
    ...extra,
  });
  if (extra.identity) deps.registry?.register(shotId, extra.identity);
  return deps.store.signedUrl(objectPath);
}

/**
 * v3: archivo por pertinencia + identidad de contenido en todo el
 * documental. Sin candidato pertinente y único → carencia explícita.
 */
async function resolveStockAnchored(shot: AllocatedShot, deps: ShotExecutionDeps, preferVideo: boolean): Promise<MediaOutcome | GapOutcome | null> {
  const visual = shot.anchoredVisual ?? { description: shot.visualIntent, motion: false };
  const contract = contractForVisual(shot.anchoredVisual);
  const toVisionTrace = (
    px: Awaited<ReturnType<NonNullable<ShotExecutionDeps["visionReview"]>["review"]>>,
  ): NonNullable<AssetSelectionTrace["visionReview"]> => ({
    status: px.status,
    autoApproved: false,
    ...(px.cacheKey ? { cacheKey: px.cacheKey } : {}),
    ...(px.promptVersion ? { promptVersion: px.promptVersion } : {}),
    ...(px.evaluatorVersion ? { evaluatorVersion: px.evaluatorVersion } : {}),
    ...(px.processingVersion ? { processingVersion: px.processingVersion } : {}),
    ...(px.provider ? { provider: px.provider } : {}),
    ...(px.model ? { model: px.model } : {}),
    costUsd: px.costUsd,
    cacheHit: px.cacheHit,
    ...(px.reason ? { reason: px.reason } : {}),
  });

  const priorRecord = await deps.store.read(shot.id, "stock");
  if (priorRecord?.status === "COMPLETED" && priorRecord.objectPath) {
    if (isCachedStockStillValid(priorRecord, shot.anchoredVisual, deps.verifiedAssets)) {
      let legacyRejected = false;
      let updatedSelection = priorRecord.selection;
      if (
        !deps.replayOnly &&
        deps.visionReview &&
        contract &&
        priorRecord.mediaType !== "video" &&
        !deps.visionReview.isTraceCurrent(priorRecord.selection?.visionReview)
      ) {
        const cachedBytes = await deps.store.getObject?.(priorRecord.objectPath).catch(() => null);
        if (cachedBytes && cachedBytes.byteLength > 0) {
          const px = await deps.visionReview.review({
            assetId: priorRecord.identity?.sourceId ?? priorRecord.objectPath,
            buffer: cachedBytes,
            mimeType: priorRecord.contentType ?? "image/jpeg",
            contract,
            assetTitle: priorRecord.selection?.candidateDescription,
          });
          const trace = toVisionTrace(px);
          if (!px.allow) {
            legacyRejected = true;
          } else {
            updatedSelection = {
              ...(priorRecord.selection ?? { relevance: "unverified" as const }),
              visionReview: trace,
            };
            await deps.store.write({
              ...priorRecord,
              selection: updatedSelection,
              updatedAtIso: new Date().toISOString(),
            });
          }
        }
      }
      if (!legacyRejected) {
        const cached = await reuseCompleted(deps, shot.id, "stock");
        if (cached) {
          return updatedSelection && cached.meta
            ? { ...cached, meta: { ...cached.meta, selection: updatedSelection } }
            : cached;
        }
      }
    } else if (deps.replayOnly) {
      throw new ShotReplayError(shot.id, "el recurso curado en caché ya no coincide con la curaduría vigente");
    }
  }
  if (deps.replayOnly) return null;
  if (!deps.registry) throw new Error("visualPipeline anchored_v1 requiere un DocumentAssetRegistry");
  const outcome = await selectStockForShot(
    // Margen: el corte puede desplazarse hasta ±0.6 s al alinearse con la voz y un fundido añade cola.
    {
      shotId: shot.id,
      visual,
      preferVideo,
      minDurationSec: shot.durationSec + STOCK_CLIP_MARGIN_SEC,
      narrationText: shot.captionText || visual.quote,
      variantIndex: deps.shotIndex,
    },
    {
      footageProvider: deps.verifiedAssets ? deps.verifiedAssets.providerFor(visual, deps.footageProvider) : deps.footageProvider,
      registry: deps.registry,
      identify: deps.identify,
      conceptTracker: deps.conceptTracker,
      verifyEntityLink: deps.verifiedAssets?.verifyEntityLink ?? deps.verifyEntityLink,
      verifyEvidenceLink: deps.verifiedAssets?.verifyEvidenceLink ?? deps.verifyEvidenceLink,
      ...(deps.verifiedAssets ? { verifyContent: deps.verifiedAssets.verifyContent } : {}),
      ...(deps.visionReview && contract
        ? {
            verifyPixels: async (candidate, buffer) => {
              const px = await deps.visionReview!.review({
                assetId: candidate.sourceId || candidate.pageUrl || candidate.url,
                buffer,
                mimeType: candidate.mimeType,
                contract,
                assetTitle: candidate.description,
              });
              return { allow: px.allow, reason: px.reason, visionReview: toVisionTrace(px) };
            },
          }
        : {}),
    },
  );
  if (outcome.status === "gap") {
    return { gap: { reason: outcome.reason, queries: outcome.queries, rejected: outcome.rejected.slice(0, 12) } };
  }
  const { candidate } = outcome;
  // Solo un vínculo confirmado por el verificador del servidor convierte el recurso en documento de archivo.
  const verified = !!(outcome.entityLink || outcome.evidenceLink);
  const record = deps.verifiedAssets?.recordOf(candidate) ?? null;
  const provenance: AssetProvenance = record
    ? {
        kind: "archival_documentary",
        provider: record.source,
        license: record.rights.kind === "LICENSED" || record.rights.kind === "OWNED" ? `${record.rights.kind}: ${record.rights.rightsReference}` : record.rights.kind,
        author: record.creator,
        pageUrl: record.sourceUrl,
        ...(creditFor(record) ? { credit: creditFor(record) } : {}),
        ...(record.regions?.length ? { regions: record.regions.map((r) => ({ ...r })), sourceWidth: record.width, sourceHeight: record.height } : {}),
      }
    : {
        kind: verified ? "archival_documentary" : "stock_illustrative",
        provider: deps.footageProvider.name,
        license: verified ? undefined : PEXELS_LICENSE,
        author: candidate.photographer,
        pageUrl: candidate.pageUrl,
      };
  const selection: AssetSelectionTrace = {
    query: outcome.query,
    tier: outcome.tier,
    relevance: outcome.assessment.relevance === "keyword_match" ? "keyword_match" : "unverified",
    score: outcome.assessment.score,
    matchedTerms: outcome.assessment.matchedTerms,
    candidateDescription: candidate.description,
    candidatesConsidered: outcome.candidatesConsidered,
    rejected: outcome.rejected.slice(0, 12),
    ...(outcome.entityLink ? { entityLink: outcome.entityLink } : {}),
    ...(outcome.evidenceLink ? { evidenceLink: outcome.evidenceLink } : {}),
    ...(outcome.reuse ? { reuse: outcome.reuse } : {}),
    ...(outcome.visionReview ? { visionReview: outcome.visionReview } : {}),
  };
  const url = await persistMedia(deps, shot.id, "stock", outcome.buffer, candidate.mimeType, candidate.extension, candidate.mediaType, deps.footageProvider.name, 0, {
    identity: outcome.identity,
    provenance,
    selection,
  });
  return {
    url,
    mediaType: candidate.mediaType,
    costUsd: 0,
    bytes: outcome.buffer.byteLength,
    provider: deps.footageProvider.name,
    reused: false,
    meta: { objectPath: deps.store.objectPathFor(shot.id, "stock", candidate.extension), identity: outcome.identity, provenance, selection },
  };
}

/** Prompt de imagen IA con dirección de fotografía de la Biblia Visual V6 + lugar/época anclados + memoria negativa dinámica. */
function aiImagePromptFor(shot: AllocatedShot, deps?: Pick<ShotExecutionDeps, "visualBible" | "beatEmotionalTone" | "conceptTracker">): string {
  const v = shot.anchoredVisual;
  if (deps?.visualBible) {
    const prevCam = deps.conceptTracker?.getLastCameraContext();
    return buildNichePhotographyPrompt({
      visualIntent: shot.visualIntent,
      bible: deps.visualBible,
      role: shot.sequenceSlot?.role,
      scale: shot.sequenceSlot?.scale,
      emotionalTone: deps.beatEmotionalTone?.[shot.beatId],
      place: v?.place,
      era: v?.era,
      isContinuation: Boolean((v as { subShot?: unknown } | undefined)?.subShot),
      avoidObjects: deps.conceptTracker?.avoidPromptTerms(),
      lastFraming: prevCam?.framing,
      lastLighting: prevCam?.lighting,
      visualModality: shot.sequenceSlot?.role === "EVIDENCE" ? "documentary_archive" : "ai_recreation",
    });
  }
  const context = v ? [v.place && `in ${v.place}`, v.era && `during ${v.era}`].filter(Boolean).join(", ") : "";
  return documentaryImagePrompt(context ? `${shot.visualIntent} (${context}; historically plausible recreation)` : shot.visualIntent);
}

/** Archivo real (Pexels, 16:9). v1/v2: consulta del shot y luego el tema (histórico); v3: resolveStockAnchored. */
async function resolveStock(shot: AllocatedShot, deps: ShotExecutionDeps, preferVideo: boolean): Promise<MediaOutcome | GapOutcome | null> {
  if (deps.visualPipeline === "anchored_v1") return resolveStockAnchored(shot, deps, preferVideo);
  const cached = await reuseCompleted(deps, shot.id, "stock");
  if (cached) return cached;
  if (deps.replayOnly) return null;
  const queries = [...new Set([shot.visualIntent, deps.topic].map((q) => q.trim()).filter(Boolean))];
  for (const query of queries) {
    try {
      let result;
      if (preferVideo) {
        result = await deps.footageProvider.fetchFootage(query, shot.durationSec, "landscape");
      } else {
        const candidates = deps.footageProvider.searchImageCandidates
          ? await deps.footageProvider.searchImageCandidates(query, "landscape")
          : [];
        result = candidates[0] ?? (await deps.footageProvider.fetchFootage(query, undefined, "landscape"));
      }
      const buffer = await deps.footageProvider.downloadFootage(result.url);
      if (buffer.byteLength === 0) continue;
      const url = await persistMedia(deps, shot.id, "stock", buffer, result.mimeType, result.extension, result.mediaType, deps.footageProvider.name, 0);
      return { url, mediaType: result.mediaType, costUsd: 0, bytes: buffer.byteLength, provider: deps.footageProvider.name, reused: false };
    } catch (err) {
      if (err instanceof SupplyUnavailableError) throw err;
      console.warn(`[atomivid:long-form:shot] archivo no disponible para ${shot.id} ("${query}"):`, err instanceof Error ? err.message : err);
    }
  }
  return null;
}

type AiImageOutcome = MediaOutcome | { unavailable: string };

const inProcessLedgers = new WeakMap<object, LedgerStore>();
function ledgerFor(deps: ShotExecutionDeps): LedgerStore {
  if (deps.ledger) return deps.ledger;
  if (supplyGuardRequired()) throw new Error("PAID_LEDGER_REQUIRED");
  let l = inProcessLedgers.get(deps);
  if (!l) {
    l = memoryLedgerStore();
    inProcessLedgers.set(deps, l);
  }
  return l;
}

/** Imagen IA con reuso durable + reserva de presupuesto; nunca regenera un STARTED incierto. */
async function resolveAiImage(shot: AllocatedShot, deps: ShotExecutionDeps, opts?: { gapFill?: boolean }): Promise<AiImageOutcome> {
  // Una recreación IA nunca representa a una persona real exigida (v4): ni se
  // reserva ni se llama al proveedor; la escena sigue a archivo verificado o carencia.
  if (shot.anchoredVisual && requiresIdentity(shot.anchoredVisual)) {
    return { unavailable: "la escena exige una persona real: una imagen IA no puede representarla" };
  }
  // Una recreación nunca prueba un hecho (v4): una escena EVIDENCE no se genera.
  if (shot.anchoredVisual && requiresEvidence(shot.anchoredVisual)) {
    return { unavailable: "la escena debe probar un hecho: una imagen IA no es una prueba" };
  }
  const existing = await deps.store.read(shot.id, "ai_image");
  const isV2Replacement = Boolean(
    !deps.replayOnly &&
    deps.gapFill?.styleId &&
    deps.gapFill.shouldReplace?.(shot.id),
  );
  const replacingOval = Boolean(isV2Replacement && existing?.styleId !== deps.gapFill!.styleId);
  if (!replacingOval) {
    const cached = await reuseCompleted(deps, shot.id, "ai_image");
    if (cached) return cached;
  }
  if (deps.replayOnly) return { unavailable: "recuperación: sin imagen IA durable (no se genera)" };
  const strict = deps.imageStyle;
  const stop = (reason: string, paidUncertain = false, resumable = false): never => {
    throw new ChosenImageProviderError(shot.id, reason, paidUncertain, resumable, true, chosenProviderLabel(deps.imageProvider.name));
  };
  // Chosen provider: an earlier STARTED is handed to the ledger, which resumes a recorded request id or refuses
  // (reconciliation); it is never sent again and its earlier reservation is still counted in the budget.
  // When replacing a legacy V1 COMPLETED oval with V2, we are starting a NEW V2 call (not resuming V1).
  const resuming = existing?.status === "STARTED" && (!replacingOval || existing.styleId === deps.gapFill?.styleId);
  if (resuming && !strict) {
    return { unavailable: "una generación anterior de esta imagen quedó sin confirmar (costo incierto) — no se regenera" };
  }
  // Chosen provider: a refusal with KNOWN zero charge (e.g. no fal credit) may be tried again on a later attempt,
  // under a new ledger key (the refused one is REFUNDED and never reused).
  // The counter survives the STARTED record of a later try, so a resumed image keeps the key that holds its request id.
  const noChargeRetry = existing?.status === "FAILED_NO_CHARGE" ? (existing.noChargeFailures ?? 1) : (existing?.noChargeFailures ?? 0);
  if (existing?.status === "FAILED_NO_CHARGE" && !strict) {
    return { unavailable: "el proveedor ya rechazó esta imagen antes" };
  }
  // Chosen provider: images rejected by the automatic check so far. One regeneration per scene, from the plan's reserve.
  const qcRejections = existing?.qcRejections ?? 0;
  if (strict && existing?.status === "QC_REJECTED" && qcRejections > MAX_QC_REGENERATIONS) {
    throw new ChosenImageProviderError(shot.id, "la imagen generada no pasó el control automático tras regenerarla", false, false, false);
  }
  const baseStyle = strict?.current();
  const usingGapFill = Boolean((opts?.gapFill || isV2Replacement) && deps.gapFill);
  const useV2Style = Boolean(usingGapFill && deps.gapFill?.styleId);
  const style = useV2Style
    ? { styleId: deps.gapFill!.styleId!, referenceImageUrls: [], match: baseStyle?.match ?? "flexible" }
    : baseStyle;
  const realUsd = Math.max(deps.units.imageUsd, deps.conservativeImageUsd ?? deps.units.imageUsd);
  if (!resuming) {
    const reserved = usingGapFill
      ? await deps.gapFill!.reserve(shot.id)
      : await deps.budget.reserveAiImage(deps.units.imageUsd, realUsd);
    if (!reserved) {
      // The durable budget never widens: retrying cannot clear this, so it is a support stop, not a retry.
      if (usingGapFill) return { unavailable: "cupo de respaldo Recraft V4 agotado" };
      if (strict) throw new ChosenImageProviderError(shot.id, qcRejections > 0 ? "no queda reserva para regenerar la imagen rechazada por el control automático"
        : "se alcanzó el presupuesto confirmado de imágenes IA", false, false, false);
      return { unavailable: "presupuesto confirmado de imágenes IA agotado" };
    }
  }

  const basePrompt = deps.visualPipeline === "anchored_v1" ? aiImagePromptFor(shot, deps) : documentaryImagePrompt(shot.visualIntent);
  const request: ImageGenerationRequest = {
    prompt: strict?.styleNote ? `${basePrompt} ${strict.styleNote}` : basePrompt,
    aspectRatio: "16:9" as const,
    maxCostUsd: realUsd,
    ...(style ? { style } : {}),
  };
  const persistedStyleId = useV2Style ? deps.gapFill!.styleId : style?.styleId;
  const persistImage = async (asset: GenerativeAsset): Promise<MediaOutcome> => {
    if (deps.visualPipeline === "anchored_v1") {
      // Recreación IA: identidad de contenido (para el registro del documental) y procedencia explícita.
      const identity: AssetIdentity = { provider: deps.imageProvider.name, ...(await (deps.identify ?? contentIdentity)(asset.buffer, "image")) };
      const provenance: AssetProvenance = { kind: "ai_recreation", provider: deps.imageProvider.name, license: "Generada por IA para este documental — recreación, no registro histórico" };
      const selection: AssetSelectionTrace = { relevance: "generated_from_intent", query: shot.visualIntent,
        ...(qc ? { review: { status: "pendiente_revision_humana" as const, qc: qc.checks } } : {}) };
      const url = await persistMedia(deps, shot.id, "ai_image", asset.buffer, asset.mimeType, asset.extension, "image", deps.imageProvider.name, asset.costUsd, {
        identity,
        provenance,
        selection,
        ...(persistedStyleId ? { styleId: persistedStyleId } : {}),
      });
      deps.conceptTracker?.record({
        sceneId: shot.id,
        text: shot.visualIntent,
        modality: "ai_recreation",
      });
      return {
        url,
        mediaType: "image",
        costUsd: asset.costUsd,
        bytes: asset.buffer.byteLength,
        provider: deps.imageProvider.name,
        reused: false,
        meta: { objectPath: deps.store.objectPathFor(shot.id, "ai_image", asset.extension), identity, provenance, selection },
      };
    }
    const url = await persistMedia(deps, shot.id, "ai_image", asset.buffer, asset.mimeType, asset.extension, "image", deps.imageProvider.name, asset.costUsd,
      persistedStyleId ? { styleId: persistedStyleId } : {});
    return { url, mediaType: "image", costUsd: asset.costUsd, bytes: asset.buffer.byteLength, provider: deps.imageProvider.name, reused: false };
  };

  let asset: GenerativeAsset;
  let providerStarted = false;
  const markStarted = async () => {
    // Supply admission happens in guardPaidCall BEFORE this hook. A refused
    // admission is resumable and must not leave an uncertain STARTED asset.
    await deps.store.write({ shotId: shot.id, kind: "ai_image", status: "STARTED", provider: deps.imageProvider.name, updatedAtIso: new Date().toISOString(),
      ...(noChargeRetry > 0 ? { noChargeFailures: noChargeRetry } : {}), ...(qcRejections > 0 ? { qcRejections } : {}),
      ...(persistedStyleId ? { styleId: persistedStyleId } : {}) });
    providerStarted = true;
  };
  const generate = async () => {
    await markStarted();
    return deps.imageProvider.generateImage({ ...request, disableRetries: true });
  };
  // PI V2 COST-7: a paid image is made durable (object + COMPLETED record) BEFORE its ledger row
  // is committed, so a crash in between leaves a reusable asset instead of a paid, lost one. A
  // storage failure still commits the row (the provider charged) and then fails the shot as before.
  let persisted: MediaOutcome | undefined;
  let persistError: unknown;
  let qc: GeneratedImageQc | undefined;
  let qcFailed: GeneratedImageQc | undefined;
  const twoStep = Boolean(strict && deps.imageProvider.submitImage && deps.imageProvider.resumeImage);
  const accept = async (a: GenerativeAsset) => {
    // Same contract as Reel generated images: never trust "the call did not throw" as "the
    // file is usable". An invalid file is paid but unusable: the gate treats it as uncertain
    // (no new call) and the shot uses its existing fallback (ASSET-FINAL).
    const validation = validateVisualAssetBuffer(a.buffer, a.mimeType);
    if (!validation.valid) throw new Error(`Imagen IA inválida de "${deps.imageProvider.name}": ${validation.reason}`);
    // Chosen provider: "generated" is not "approved". A measurable defect keeps the (paid, committed) image out of the
    // video; the scene is regenerated once from the plan's reserve below. Never a silent stock substitute.
    if (strict) {
      qc = await checkGeneratedImage(a, "16:9", { stats: deps.imageStats });
      if (!qc.passed) qcFailed = qc;
    }
    // The paid image is stored FIRST: whatever the style outcome, it is never lost or paid again.
    if (!qcFailed) {
      try {
        persisted = await persistImage(a);
      } catch (err) {
        if (err instanceof SupplyUnavailableError) throw err;
        persistError = err;
      }
    }
    // Chosen style: the style created by the first image is persisted BEFORE any other image is requested. fal may
    // omit style_id (optional in its schema): the video's policy then stops further images or keeps the references.
    if (strict && !style?.styleId) {
      if (a.styleId) await strict.adopt(a.styleId);
      else await strict.missing(a.providerJobId);
    }
    // The provider's job id travels in the ledger result so a later attempt can re-read a paid result (GET only).
    return { result: a, costUsd: a.costUsd, resultRef: `shot-asset:${shot.id}:ai_image${useV2Style ? ":style-v2" : ""}${twoStep && a.providerJobId ? `:job=${a.providerJobId}` : ""}` };
  };
  try {
    if (deps.imageProvider.name === "fixture") {
      asset = await generate();
    } else {
      // Puerta de llamadas pagadas (PI V2 B1, RB-01): fila en pi_paid_operations antes del HTTP;
      // COMMITTED sin registro COMPLETED (el reuso de arriba no lo encontró) no regenera.
      // When replacing a V1 oval with V2 full-bleed, use a distinct ledger shotId/fingerprint so the
      // historical V1 row stays intact and the V2 replacement is independently idempotent.
      const guarded = await guardPaidCall<GenerativeAsset>(
        ledgerFor(deps),
        {
          projectId: deps.metadata?.requestId ?? "unknown-request",
          shotId: useV2Style ? `ai_image:${shot.id}:style-v2` : `ai_image:${shot.id}`,
          provider: deps.imageProvider.name,
          model: deps.imageProvider.name,
          method: "generate_image",
          // Stable across attempts: never the signed reference URLs or the style id (set after the first image).
          inputFingerprint: strict
            ? { prompt: request.prompt, aspectRatio: request.aspectRatio, style: "chosen-video-style", match: style?.match ?? null, noChargeRetry,
                ...(useV2Style ? { styleId: deps.gapFill!.styleId } : {}),
                ...(qcRejections > 0 ? { regeneration: qcRejections } : {}) }
            : { prompt: request.prompt, aspectRatio: request.aspectRatio, ...(useV2Style ? { styleId: deps.gapFill!.styleId } : {}) },
          reservedUsd: Math.max(0, realUsd),
        },
        {
          call: async () => accept(await generate()),
          // Chosen provider with a queue (Recraft/fal): the request id is recorded BEFORE polling and resumed on retry.
          ...(twoStep ? {
            submit: async () => {
              await markStarted();
              return deps.imageProvider.submitImage!({ ...request, disableRetries: true });
            },
            resume: async (providerJobId: string) => accept(await deps.imageProvider.resumeImage!(providerJobId, request)),
          } : {}),
          // A COMMITTED image whose object was lost (upload failed after the charge): with a queue provider the paid
          // result is read again by its request id — a GET, never a new submission or charge. Otherwise unavailable.
          load: async (resultRef: string) => {
            const job = twoStep ? /:job=([A-Za-z0-9-]{8,64})$/.exec(resultRef)?.[1] : undefined;
            if (!job) return null;
            try {
              const a = await deps.imageProvider.resumeImage!(job, request);
              const validation = validateVisualAssetBuffer(a.buffer, a.mimeType);
              if (!validation.valid) return null;
              qc = await checkGeneratedImage(a, "16:9", { stats: deps.imageStats });
              if (!qc.passed) { qcFailed = qc; return a; }
              persisted = await persistImage(a);
              return a;
            } catch (err) {
              if (err instanceof SupplyUnavailableError) throw err;
              return null;
            }
          },
          // El proveedor ya reintenta una vez por su cuenta ante un rechazo explícito (openai.ts).
          maxRejectedRetries: 0,
        },
      );
      asset = guarded.result;
      // The billed cost replaces the reservation; a higher bill is counted in full.
      if (!guarded.reused && !usingGapFill) await deps.budget.settle(realUsd, guarded.costUsd);
    }
  } catch (err) {
    const releaseSlot = () => usingGapFill ? deps.gapFill!.release(shot.id) : deps.budget.releaseAiImage(deps.units.imageUsd, realUsd);
    if (err instanceof SupplyUnavailableError || err instanceof JobEnvelopeExhaustedError || err instanceof JobEnvelopeMismatchError) {
      // Refused BEFORE any HTTP request reached the provider: release the unstarted slot and preserve the exact error.
      if (!providerStarted && !resuming) await releaseSlot();
      throw err;
    }
    if (err instanceof ChosenImageProviderError || err instanceof RecraftStyleMissingError) throw err;
    if (deps.allowFallbackOnUncertain && (err instanceof SubmissionInFlightError || err instanceof ReconciliationRequiredError)) {
      // Keep the uncertain ledger row intact and counted inside the budget (never resent); isolate this shot only.
      return { unavailable: "operación incierta aislada (no reenviada); se conserva contabilizada en el presupuesto" };
    }
    if (err instanceof PaidResultUnavailableError) {
      // Nada se envió ni se cobró en este intento: la reserva vuelve al presupuesto.
      if (!resuming) await releaseSlot();
      if (strict) stop("ya se pagó en un intento anterior y su resultado no está disponible", true);
      return { unavailable: "esta imagen ya se pagó en un intento anterior y su resultado no está disponible — no se regenera" };
    }
    // Chosen provider: only the gate's FINAL refusals (row REFUNDED, provably unbilled) are zero-charge. A 429/5xx is
    // billing-uncertain for the ledger (RECONCILIATION_REQUIRED) and must never be retried under a new key.
    const zeroCharge = err instanceof GenerativeProviderError && !err.providerJobId
      && (strict ? CHOSEN_PROVIDER_NO_CHARGE_REASONS.has(err.reason) : NO_CHARGE_IMAGE_REASONS.has(err.reason));
    if (err instanceof GenerativeProviderError && zeroCharge) {
      await deps.store.write({ shotId: shot.id, kind: "ai_image", status: "FAILED_NO_CHARGE", provider: deps.imageProvider.name, updatedAtIso: new Date().toISOString(),
        ...(strict ? { noChargeFailures: noChargeRetry + 1 } : {}) });
      if (!resuming) await releaseSlot();
      if (strict) stop(`rechazada sin costo: ${err.reason}`);
      return { unavailable: `imagen IA rechazada sin costo (${err.reason})` };
    }
    // Costo incierto: queda STARTED (nunca se regenera) y la reserva queda contada.
    if (strict) {
      const recorded = err instanceof GenerativeProviderError && Boolean(err.providerJobId);
      if (deps.allowFallbackOnUncertain && !recorded) {
        return { unavailable: "operación incierta aislada (no reenviada); se conserva contabilizada en el presupuesto" };
      }
      stop(err instanceof GenerativeProviderError ? err.reason : "resultado no confirmado", !recorded, recorded && err instanceof GenerativeProviderError && err.reason === "timeout");
    }
    return { unavailable: `imagen IA falló (${err instanceof GenerativeProviderError ? err.reason : "error inesperado"})` };
  }
  if (persistError !== undefined) throw persistError;
  if (strict && qcFailed) {
    // Paid and committed, but unusable: recorded (never reused), then regenerated once under a NEW ledger key.
    await deps.store.write({ shotId: shot.id, kind: "ai_image", status: "QC_REJECTED", provider: deps.imageProvider.name, updatedAtIso: new Date().toISOString(),
      ...(noChargeRetry > 0 ? { noChargeFailures: noChargeRetry } : {}), qcRejections: qcRejections + 1 });
    console.warn(`[atomivid:long-form:qc] imagen rechazada ${shot.id}: ${qcFailed.checks.filter((c) => !c.ok).map((c) => c.detail).join("; ")}`);
    return resolveAiImage(shot, deps, opts);
  }
  if (persisted) return persisted;
  if (deps.requireReal && deps.imageProvider.name === "fixture") {
    throw new Error(`Shot ${shot.id}: el proveedor de imagen resolvió a fixture en una producción real.`);
  }
  return persistImage(asset);
}

function mediaResult(shot: AllocatedShot, media: MediaOutcome, executedType: ShotType, ledger: AiVideoLedgerState, deviationReason?: string): ShotExecution {
  return {
    shotId: shot.id,
    asset: { kind: "media", mediaType: media.mediaType, url: media.url },
    executedType,
    costUsd: media.costUsd,
    bufferBytes: media.bytes,
    providerUsed: media.provider,
    reused: media.reused,
    attributedCostUsd: media.reused ? (media.priorCostUsd ?? 0) : media.costUsd,
    deviation: deviationReason ? { planned: shot.type, executed: executedType, reason: deviationReason } : undefined,
    aiVideoLedger: ledger,
    assetMeta: media.meta,
  };
}

/**
 * Tarjeta anclada (v3): el dato destacable del pasaje como título y el
 * propio pasaje, breve, como cuerpo — nunca el título del documental.
 * Sin dato (tarjeta por CARENCIA): solo el pasaje, como título grande.
 */
export function anchoredTextCard(shot: { narrationFragment?: string; captionText: string }): { kind: "text"; title: string; body: string; isFixture: false; size: "large" } {
  const fragment = shot.narrationFragment ?? shot.captionText;
  const fact = salientFact(fragment);
  // "large": título ≥ 72 px / cuerpo ≥ 44 px; los límites de caracteres garantizan que cabe (render-approval.ts lo comprueba).
  return fact
    ? { kind: "text", title: fact, body: clip(fragment, 110), isFixture: false, size: "large" }
    : { kind: "text", title: clip(fragment, 90), body: "", isFixture: false, size: "large" };
}

function textResult(shot: AllocatedShot, deps: ShotExecutionDeps, ledger: AiVideoLedgerState, reason?: string, gap?: ShotAssetMeta["gap"]): ShotExecution {
  const anchored = deps.visualPipeline === "anchored_v1" && shot.narrationFragment !== undefined;
  return {
    shotId: shot.id,
    asset: { kind: "graphic", graphic: anchored ? anchoredTextCard(shot) : textCardForShot(shot, deps.topic) },
    executedType: "text",
    costUsd: 0,
    bufferBytes: 0,
    providerUsed: "deterministic",
    reused: false,
    attributedCostUsd: 0,
    deviation: reason ? { planned: shot.type, executed: "text", reason } : undefined,
    aiVideoLedger: ledger,
    assetMeta: gap ? { gap } : undefined,
  };
}

async function stockOrText(shot: AllocatedShot, deps: ShotExecutionDeps, ledger: AiVideoLedgerState, preferVideo: boolean, reason?: string): Promise<ShotExecution> {
  if (deps.visualPipeline === "anchored_v1") {
    // Una sola selección (video primero y luego fotos, dentro de stock-selection.ts).
    const outcome = await resolveStock(shot, deps, preferVideo);
    if (outcome && "gap" in outcome) {
      if (deps.gapFill && !deps.replayOnly && recreationEligible({ type: "ken_burns_image", anchoredVisual: shot.anchoredVisual })) {
        const filled = await resolveAiImage(shot, deps, { gapFill: true });
        if (!("unavailable" in filled)) {
          return mediaResult(shot, filled, "generated_placeholder", ledger, `${reason ? `${reason}; ` : ""}respaldo Recraft V4 autorizado por brecha de archivo`);
        }
        return textResult(shot, deps, ledger, `${reason ? `${reason}; ` : ""}carencia de material pertinente: ${outcome.gap.reason} (${filled.unavailable})`, outcome.gap);
      }
      return textResult(shot, deps, ledger, `${reason ? `${reason}; ` : ""}carencia de material pertinente: ${outcome.gap.reason}`, outcome.gap);
    }
    if (outcome) {
      const executed: ShotType = outcome.mediaType === "video" ? "stock_video" : "ken_burns_image";
      const sameFamily = shot.type === "stock_video" || shot.type === "stock_image" || shot.type === "ken_burns_image";
      return mediaResult(shot, outcome, executed, ledger, reason ?? (sameFamily ? undefined : "fallback a archivo real"));
    }
    return textResult(shot, deps, ledger, reason ? `${reason}; archivo real no disponible` : "archivo real no disponible");
  }
  const first = preferVideo ? await resolveStock(shot, deps, true) : null;
  const stock = (first && !("gap" in first) ? first : null) ?? (await resolveStock(shot, deps, false));
  if (stock && "gap" in stock) return textResult(shot, deps, ledger, reason ? `${reason}; archivo real no disponible` : "archivo real no disponible");
  if (stock) {
    const executed: ShotType = stock.mediaType === "video" ? "stock_video" : "ken_burns_image";
    const sameFamily = shot.type === "stock_video" || shot.type === "stock_image" || shot.type === "ken_burns_image";
    return mediaResult(shot, stock, executed, ledger, reason ?? (sameFamily ? undefined : "fallback a archivo real"));
  }
  return textResult(shot, deps, ledger, reason ? `${reason}; archivo real no disponible` : "archivo real no disponible");
}

export async function executeShot(shot: AllocatedShot, deps: ShotExecutionDeps, ledger: AiVideoLedgerState): Promise<ShotExecution> {
  switch (shot.type) {
    case "text":
    case "diagram":
    case "map":
      return textResult(shot, deps, ledger);
    case "stock_video":
      return stockOrText(shot, deps, ledger, true);
    case "stock_image":
    case "ken_burns_image": {
      const cls = shot.anchoredVisual?.beatClass;
      const archivalLocked = cls === "IDENTITY" || cls === "EVIDENCE";
      return stockOrText(shot, deps, ledger, Boolean(deps.preferVideoForStock) && !archivalLocked);
    }
    case "generated_placeholder": {
      const image = await resolveAiImage(shot, deps);
      if ("unavailable" in image) return stockOrText(shot, deps, ledger, false, image.unavailable);
      return mediaResult(shot, image, "generated_placeholder", ledger);
    }
    case "ai_video": {
      const cachedClip = await reuseCompleted(deps, shot.id, "ai_video");
      if (cachedClip) {
        return mediaResult(shot, { ...cachedClip, mediaType: "video" }, "ai_video", recordAiVideoSpend(ledger, shot.durationSec, 0));
      }
      const reference = await resolveAiImage(shot, deps);
      if ("unavailable" in reference) return stockOrText(shot, deps, ledger, false, `sin imagen de referencia para video IA: ${reference.unavailable}`);
      if (!deps.videoProvider || deps.replayOnly) return mediaResult(shot, reference, "generated_placeholder", ledger, "proveedor de video IA no configurado");

      const bible = deps.visualBible;
      const outcome = await resolveAiVideoForShot({
        shot: {
          ...shot,
          referenceAsset: reference.url,
          ...(bible && !shot.motionDescription ? { motionDescription: `Subtle natural documentary camera motion (${bible.cadence} cadence), smooth realistic physics` } : {}),
        },
        totalDocumentaryDurationSec: deps.totalDurationSec,
        ledger,
        videoProvider: deps.videoProvider,
        aspectRatio: "16:9",
        costConfig: deps.aiVideoCostConfig,
        billedDurationSec: deps.units.veoBilledSeconds,
        requireReal: deps.requireReal,
        ...(bible
          ? {
              contextNotes: [
                `Lighting: ${bible.lighting}`,
                `Palette: ${bible.palette}`,
                `Optics: ${bible.lensAndDepth}`,
              ],
              negativeSignals: ["text", "watermarks", "logos", ...bible.negativeConstraints.slice(0, 4)],
            }
          : {}),
        metadata: deps.metadata,
      });
      if (outcome.status === "skipped") {
        return mediaResult(shot, reference, "generated_placeholder", ledger, `video IA no generado: ${outcome.reason}`);
      }
      const url = await persistMedia(deps, shot.id, "ai_video", outcome.clip.buffer, outcome.clip.mimeType, outcome.clip.extension, "video", outcome.clip.provider, outcome.clip.costUsd);
      return mediaResult(
        shot,
        { url, mediaType: "video", costUsd: outcome.clip.costUsd + reference.costUsd, bytes: outcome.clip.buffer.byteLength, provider: outcome.clip.provider, reused: false },
        "ai_video",
        recordAiVideoSpend(ledger, shot.durationSec, outcome.clip.costUsd),
      );
    }
    default: {
      const exhaustive: never = shot.type;
      throw new Error(`executeShot: tipo no manejado ${exhaustive}`);
    }
  }
}
