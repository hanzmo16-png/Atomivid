/**
 * Pixel-level multimodal vision validation, contextual idempotent caching,
 * atomic concurrency-safe budget reservations, multi-provider resilience, and
 * automatic candidate substitution for Cinematic V6 curated documentary assets.
 *
 * Security & profitability invariants:
 * - Auto-approval is STRICTLY DISABLED (`VISION_AUTO_APPROVE_ENABLED = false`)
 *   until accuracy is formally certified against a labeled benchmark.
 * - Legitimate text (scientific charts, maps, infographics, historical documents)
 *   is explicitly distinguished from intrusive watermarks / stock agency logos.
 * - Legitimate archival group photos depicting the target person are accepted
 *   when `groupPhotoMatchesIdentity === true`; unidentifiable crowd shots are rejected.
 * - Cache keys distinguish asset SHA-256, contract key, normalized proposition,
 *   documentary topic context, provider, model, prompt version, evaluator version,
 *   and thumbnail processing version.
 * - Target cost: USD 0.15 / 30-min documentary. Provisional safety cap: USD 0.45.
 */
import { createHash } from "node:crypto";
import type { CuratableAsset, LinkContract } from "./verified-assets";
import {
  scoreCommonsProposalForContract,
  validateCreditText,
  validateSemanticContractMatch,
} from "./asset-semantics";

/** Strictly OFF until vision precision is certified by the owner. */
export const VISION_AUTO_APPROVE_ENABLED = false;

export const VISION_PROMPT_VERSION = "v2.0";
export const VISION_EVALUATOR_VERSION = "v2.0";
export const VISION_PROCESSING_VERSION = "thumb-768-q82-v1";

export const VISION_TARGET_COST_PER_DOC_USD = 0.15;
export const MIN_VISION_CONFIDENCE = 0.75;
export const VISION_THUMBNAIL_MAX_LONG_SIDE_PX = 768;

export const VISION_ENTITY_TYPES = [
  "person",
  "group_photo",
  "building",
  "place",
  "monument",
  "chart",
  "diagram",
  "map",
  "infographic",
  "document",
  "spacecraft_or_celestial",
  "sports_action",
  "medical_media",
  "transport_media",
  "animal_or_nature",
  "other",
] as const;
export type VisionEntityType = (typeof VISION_ENTITY_TYPES)[number];

export type VisionErrorKind =
  | "auth_error"
  | "rate_limited"
  | "upstream_error"
  | "timeout"
  | "not_configured"
  | "invalid_response";

export class VisionProviderError extends Error {
  readonly kind: VisionErrorKind;
  readonly httpStatus?: number;
  readonly billingUncertain: boolean;

  constructor(
    kind: VisionErrorKind,
    message: string,
    opts: { httpStatus?: number; billingUncertain?: boolean } = {},
  ) {
    super(message);
    this.name = "VisionProviderError";
    this.kind = kind;
    this.httpStatus = opts.httpStatus;
    this.billingUncertain = opts.billingUncertain ?? (kind === "upstream_error" || kind === "timeout");
  }
}

export type VisionReviewOutcome =
  | "RECOMMEND_APPROVE_HUMAN_REQUIRED"
  | "REJECT_AND_REPLACE"
  | "NEEDS_HUMAN_REVIEW"
  | "UNVERIFIED";

export type VisionReviewVerdict = {
  matchesContract: boolean;
  depictedEntityType: VisionEntityType;
  visibleSubject: string;
  confidence: number;
  /** True ONLY for intrusive watermarks, stock agency logos, or spam overlays. */
  detectedWatermarkOrStockLogo: boolean;
  /** True for legitimate embedded text (chart axes, map labels, document prose, citations). */
  detectedLegitimateText: boolean;
  /** True when a group photo clearly depicts and identifies the target person. */
  groupPhotoMatchesIdentity: boolean;
  issues: string[];
  reason: string;
};

export type VisionTokenUsage = {
  inputTokens: number;
  outputTokens: number;
};

export type VisionPricingRates = {
  inputUsdPer1MTokens: number;
  outputUsdPer1MTokens: number;
};

/** Confirmed standard pricing for `claude-sonnet-5` (USD 2/M input, USD 10/M output). */
export const DEFAULT_VISION_PRICING: VisionPricingRates = {
  inputUsdPer1MTokens: 2,
  outputUsdPer1MTokens: 10,
};

export type VisionImageInput = {
  buffer: Buffer;
  mimeType: "image/jpeg" | "image/png" | "image/webp" | "image/gif";
};

export type VisionProviderResult = {
  rawText: string;
  usage: VisionTokenUsage;
  model: string;
  costUsd: number;
  providerJobId?: string;
};

export interface VisionReviewProvider {
  readonly name: string;
  readonly model: string;
  isAvailable(): boolean;
  reviewImage(input: {
    image: VisionImageInput;
    prompt: string;
    maxTokens: number;
    maxCostUsd: number;
  }): Promise<VisionProviderResult>;
}

export type VisionCacheContext = {
  assetSha256: string;
  contractKey: string;
  proposition: string;
  topicContext: string;
  provider: string;
  model: string;
  promptVersion?: string;
  evaluatorVersion?: string;
  processingVersion?: string;
};

export type VisionReviewRecord = {
  cacheKey: string;
  requestId: string;
  assetId: string;
  assetSha256: string;
  contractKey: string;
  propositionNormalized: string;
  topicContextNormalized: string;
  promptVersion: string;
  evaluatorVersion: string;
  processingVersion: string;
  provider: string;
  model: string;
  outcome: VisionReviewOutcome;
  autoApproved: false;
  verdict: VisionReviewVerdict | null;
  parseError?: string;
  providerError?: { kind: VisionErrorKind; message: string; billingUncertain: boolean };
  usage: VisionTokenUsage;
  costUsd: number;
  reviewedAt: string;
};

export type VisionBudgetConfig = {
  maxImagesPerDocumentary: number;
  maxCostPerImageUsd: number;
  maxTotalVisionUsd: number;
  leaseSeconds?: number;
};

export const DEFAULT_VISION_BUDGET: VisionBudgetConfig = {
  maxImagesPerDocumentary: 30,
  maxCostPerImageUsd: 0.02,
  maxTotalVisionUsd: 0.45,
  leaseSeconds: 900,
};

export function resolveVisionBudgetConfig(
  env: Record<string, string | undefined> = process.env,
  overrides: Partial<VisionBudgetConfig> = {},
): VisionBudgetConfig {
  const num = (raw: string | undefined, fb: number, min: number, max: number) => {
    const parsed = raw ? Number(raw) : NaN;
    return Number.isFinite(parsed) && parsed >= min && parsed <= max ? parsed : fb;
  };
  return {
    maxImagesPerDocumentary: overrides.maxImagesPerDocumentary ?? Math.floor(num(env.VISION_MAX_IMAGES_PER_DOC, DEFAULT_VISION_BUDGET.maxImagesPerDocumentary, 1, 200)),
    maxCostPerImageUsd: overrides.maxCostPerImageUsd ?? num(env.VISION_MAX_COST_PER_IMAGE_USD, DEFAULT_VISION_BUDGET.maxCostPerImageUsd, 0.001, 0.5),
    maxTotalVisionUsd: overrides.maxTotalVisionUsd ?? num(env.VISION_MAX_TOTAL_USD, DEFAULT_VISION_BUDGET.maxTotalVisionUsd, 0.01, 2),
    leaseSeconds: overrides.leaseSeconds ?? DEFAULT_VISION_BUDGET.leaseSeconds,
  };
}

export type VisionReservationStatus =
  | "RESERVED"
  | "COMMITTED"
  | "RELEASED"
  | "UNCERTAIN"
  | "ABANDONED_UNCERTAIN";

export type VisionReserveDecision =
  | { admit: true; usedCount: number; usedUsd: number; leaseExpiresAt: string }
  | {
      admit: false;
      reason:
        | "INVALID_INPUT"
        | "PER_IMAGE_CAP_EXCEEDED"
        | "ALREADY_COMMITTED"
        | "BILLING_UNCERTAIN"
        | "IN_FLIGHT"
        | "MAX_IMAGES_EXCEEDED"
        | "MAX_TOTAL_USD_EXCEEDED";
      status?: VisionReservationStatus;
      usedCount?: number;
      usedUsd?: number;
    };

export type VisionBudgetSnapshot = {
  requestId: string;
  totalExposureUsd: number;
  committedUsd: number;
  reservedUsd: number;
  uncertainUsd: number;
  committedCount: number;
  reservedCount: number;
  uncertainCount: number;
  releasedCount: number;
};

/**
 * Concurrency-safe, persistent reservation store backed by PostgreSQL RPCs
 * (`pg_advisory_xact_lock`) in production and a serialized mutex in offline tests.
 */
export interface AtomicVisionBudgetStore {
  tryReserve(input: {
    requestId: string;
    cacheKey: string;
    provider: string;
    model: string;
    reserveUsd: number;
    config: VisionBudgetConfig;
    nowIso?: string;
  }): Promise<VisionReserveDecision>;
  settle(input: { requestId: string; cacheKey: string; actualUsd: number; nowIso?: string }): Promise<boolean>;
  /** Single-transaction atomic settle + verdict cache write (cross-process safe in PostgreSQL). */
  settleAndCache?(input: {
    requestId: string;
    cacheKey: string;
    actualUsd: number;
    record: VisionReviewRecord;
    nowIso?: string;
  }): Promise<boolean>;
  releaseUnbilled(input: { requestId: string; cacheKey: string; errorKind: string; nowIso?: string }): Promise<boolean>;
  markUncertain(input: { requestId: string; cacheKey: string; errorKind: string; nowIso?: string }): Promise<boolean>;
  reclaimAbandoned(input: { requestId: string; nowIso?: string }): Promise<number>;
  snapshot(requestId: string): Promise<VisionBudgetSnapshot>;
}

export interface VisionReviewCacheStore {
  load(): Promise<Record<string, VisionReviewRecord>>;
  save(records: Record<string, VisionReviewRecord>): Promise<void>;
  /**
   * Serialized read-merge-write for a single cache record so concurrent reviews
   * inside one worker process never overwrite each other (lost-update bug).
   */
  merge?(key: string, record: VisionReviewRecord): Promise<void>;
}

export function isVisionReviewEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.VISION_REVIEW_ENABLED === "true";
}

/** Auto-approval stays locked OFF in code until certified; env flags cannot silently turn it on. */
export function isVisionAutoApproveEnabled(): false {
  return VISION_AUTO_APPROVE_ENABLED;
}

export function sha256Hex(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

export function normalizeContextText(raw: string | undefined): string {
  return (raw ?? "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export function canonicalContractKey(contract: LinkContract): string {
  if (contract.kind === "IDENTITY") {
    return `IDENTITY:${normalizeContextText(contract.name)}`;
  }
  const src = [...new Set(contract.sourceIds.map((s) => s.trim()).filter(Boolean))].sort().join("+");
  const cl = [...new Set((contract.claimIds ?? []).map((s) => s.trim()).filter(Boolean))].sort().join("+");
  return `EVIDENCE:${src}${cl ? `|${cl}` : ""}`;
}

export function contractProposition(contract: LinkContract): string {
  return contract.kind === "IDENTITY" ? contract.name : contract.proposition;
}

/**
 * Full contextual cache key distinguishing pixels, contract, proposition wording,
 * documentary topic, provider, model, prompt version, evaluator version, and
 * thumbnail processing version.
 */
export function visionCacheKey(ctx: VisionCacheContext): string {
  const payload = [
    ctx.assetSha256.trim().toLowerCase(),
    ctx.contractKey.trim(),
    normalizeContextText(ctx.proposition),
    normalizeContextText(ctx.topicContext),
    ctx.provider.trim().toLowerCase(),
    ctx.model.trim().toLowerCase(),
    (ctx.promptVersion ?? VISION_PROMPT_VERSION).trim(),
    (ctx.evaluatorVersion ?? VISION_EVALUATOR_VERSION).trim(),
    (ctx.processingVersion ?? VISION_PROCESSING_VERSION).trim(),
  ].join("|");
  return createHash("sha256").update(payload).digest("hex");
}

export function estimateVisionReviewCostUsd(
  usage: VisionTokenUsage,
  rates: VisionPricingRates = DEFAULT_VISION_PRICING,
): number {
  const input = Math.max(0, Number.isFinite(usage.inputTokens) ? usage.inputTokens : 0);
  const output = Math.max(0, Number.isFinite(usage.outputTokens) ? usage.outputTokens : 0);
  const usd = (input / 1_000_000) * rates.inputUsdPer1MTokens + (output / 1_000_000) * rates.outputUsdPer1MTokens;
  return Number(usd.toFixed(6));
}

export function classifyVisionError(err: unknown): VisionProviderError {
  if (err instanceof VisionProviderError) return err;
  const anyErr = err as { status?: number; name?: string; message?: string } | null;
  const status = typeof anyErr?.status === "number" ? anyErr.status : undefined;
  const message = (anyErr?.message ?? String(err)).slice(0, 200);
  if (status === 401 || status === 403 || /\b(?:401|403|unauthorized|forbidden|authentication_error|permission_error)\b/i.test(message)) {
    return new VisionProviderError("auth_error", message, { httpStatus: status, billingUncertain: false });
  }
  if (status === 429 || /\b(?:429|rate_limit|resource_exhausted)\b/i.test(message)) {
    return new VisionProviderError("rate_limited", message, { httpStatus: 429, billingUncertain: false });
  }
  if (anyErr?.name === "TimeoutError" || anyErr?.name === "AbortError" || /\b(?:timeout|timed out|aborted)\b/i.test(message)) {
    return new VisionProviderError("timeout", message, { billingUncertain: true });
  }
  if (typeof status === "number" && status >= 500) {
    return new VisionProviderError("upstream_error", message, { httpStatus: status, billingUncertain: true });
  }
  if (/not_configured|api.?key.*missing|no configurada/i.test(message)) {
    return new VisionProviderError("not_configured", message, { billingUncertain: false });
  }
  return new VisionProviderError("upstream_error", message, { httpStatus: status, billingUncertain: true });
}

export function buildVisionReviewPrompt(
  contract: LinkContract,
  opts: { topicContext?: string; assetTitle?: string } = {},
): string {
  const entityList = VISION_ENTITY_TYPES.join(" | ");
  const topicLine = opts.topicContext ? `Documentary topic: ${opts.topicContext}\n` : "";
  const titleLine = opts.assetTitle ? `Claimed source label (DO NOT TRUST blindly — verify pixels only): ${opts.assetTitle}\n` : "";
  const contractLine =
    contract.kind === "IDENTITY"
      ? [
          `Contract: IDENTITY — must visually depict the real person "${contract.name}".`,
          `A single portrait OR a legitimate historical/archival group photo where "${contract.name}" is clearly featured is valid (set "groupPhotoMatchesIdentity": true only if "${contract.name}" is clearly identified).`,
          `Reject if pixels show a house, building, observatory exterior, statue, monument, plaque, unrelated ledger/document, sports action for a non-sports documentary, unidentifiable crowd, intrusive watermark/stock logo, or a different person.`,
        ].join("\n")
      : [
          `Contract: EVIDENCE — must visually support the proposition: "${contract.proposition}".`,
          `Legitimate text inside scientific charts, maps, infographics, instrument labels, and historical documents IS ALLOWED (set "detectedLegitimateText": true and "detectedWatermarkOrStockLogo": false).`,
          `Reject ONLY intrusive watermarks, stock agency logos, spam overlays, unrelated subjects, out-of-domain medical/sports/transport charts, generic placeholder diagrams without matching labels, or illegible/blank images.`,
        ].join("\n");

  return [
    "You are a strict documentary fact-checking vision reviewer.",
    "Judge ONLY what is actually visible in the image pixels. Filenames and captions may be wrong or misleading.",
    topicLine + titleLine + contractLine,
    "",
    "Respond ONLY with a single JSON object (no markdown commentary) with exactly these keys:",
    "{",
    '  "matchesContract": boolean,',
    `  "depictedEntityType": one of [${entityList}],`,
    '  "visibleSubject": short objective description of what the pixels show,',
    '  "confidence": number between 0 and 1,',
    '  "detectedWatermarkOrStockLogo": boolean (true ONLY for intrusive watermarks, stock logos, or foreign spam overlays — NOT chart/map/document text),',
    '  "detectedLegitimateText": boolean (true when image contains legitimate chart labels, map text, infographic captions, or archival document prose),',
    '  "groupPhotoMatchesIdentity": boolean (true when a group photo clearly depicts and identifies the target person; false otherwise),',
    '  "issues": array of short strings describing concrete defects (empty if none),',
    '  "reason": concise justification of your verdict',
    "}",
  ].join("\n");
}

function extractJsonObject(rawText: string): string | null {
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) return null;
  return candidate.slice(start, end + 1);
}

/** Strict fail-closed parser for multimodal vision JSON responses. */
export function parseVisionReviewResponse(
  rawText: string,
): { ok: true; verdict: VisionReviewVerdict } | { ok: false; error: string } {
  const jsonText = extractJsonObject(rawText);
  if (!jsonText) return { ok: false, error: "respuesta de visión sin objeto JSON" };
  let parsed: Record<string, unknown>;
  try {
    const val = JSON.parse(jsonText);
    if (!val || typeof val !== "object" || Array.isArray(val)) {
      return { ok: false, error: "respuesta de visión no es un objeto" };
    }
    parsed = val as Record<string, unknown>;
  } catch (err) {
    return { ok: false, error: `JSON inválido de visión: ${err instanceof Error ? err.message : String(err)}` };
  }

  if (typeof parsed.matchesContract !== "boolean") {
    return { ok: false, error: "campo matchesContract ausente o no booleano" };
  }
  const entityType = parsed.depictedEntityType;
  if (typeof entityType !== "string" || !(VISION_ENTITY_TYPES as readonly string[]).includes(entityType)) {
    return { ok: false, error: `depictedEntityType inválido (${String(entityType)})` };
  }
  if (typeof parsed.visibleSubject !== "string" || !parsed.visibleSubject.trim()) {
    return { ok: false, error: "visibleSubject ausente o vacío" };
  }
  if (typeof parsed.confidence !== "number" || !Number.isFinite(parsed.confidence) || parsed.confidence < 0 || parsed.confidence > 1) {
    return { ok: false, error: `confidence fuera de [0,1] (${String(parsed.confidence)})` };
  }
  // Support new distinct fields; fall back strictly only when legacy field is explicitly present.
  const hasNewWatermark = typeof parsed.detectedWatermarkOrStockLogo === "boolean";
  const hasLegacyWatermark = typeof parsed.detectedTextOrWatermark === "boolean";
  if (!hasNewWatermark && !hasLegacyWatermark) {
    return { ok: false, error: "detectedWatermarkOrStockLogo ausente o no booleano" };
  }
  const detectedWatermarkOrStockLogo = hasNewWatermark
    ? (parsed.detectedWatermarkOrStockLogo as boolean)
    : (parsed.detectedTextOrWatermark as boolean);
  const detectedLegitimateText =
    typeof parsed.detectedLegitimateText === "boolean" ? parsed.detectedLegitimateText : false;
  const groupPhotoMatchesIdentity =
    typeof parsed.groupPhotoMatchesIdentity === "boolean" ? parsed.groupPhotoMatchesIdentity : false;

  if (!Array.isArray(parsed.issues) || !parsed.issues.every((i) => typeof i === "string")) {
    return { ok: false, error: "issues debe ser un arreglo de strings" };
  }
  if (typeof parsed.reason !== "string" || !parsed.reason.trim()) {
    return { ok: false, error: "reason ausente o vacío" };
  }

  return {
    ok: true,
    verdict: {
      matchesContract: parsed.matchesContract,
      depictedEntityType: entityType as VisionEntityType,
      visibleSubject: parsed.visibleSubject.trim(),
      confidence: parsed.confidence,
      detectedWatermarkOrStockLogo,
      detectedLegitimateText,
      groupPhotoMatchesIdentity,
      issues: parsed.issues.map((i) => i.trim()).filter(Boolean),
      reason: parsed.reason.trim(),
    },
  };
}

const IDENTITY_NON_PERSON_TYPES: ReadonlySet<VisionEntityType> = new Set([
  "building",
  "place",
  "monument",
  "chart",
  "diagram",
  "map",
  "infographic",
  "document",
  "spacecraft_or_celestial",
  "medical_media",
  "transport_media",
  "animal_or_nature",
]);

/**
 * Deterministic policy gate turning a pixel-vision verdict into an action.
 * - Legitimate text on charts/maps/infographics/documents is NEVER rejected.
 * - Watermarks / stock agency logos are ALWAYS rejected.
 * - Legitimate group photos depicting the target person pass when
 *   `groupPhotoMatchesIdentity === true`.
 * - Auto-approval remains strictly disabled (`RECOMMEND_APPROVE_HUMAN_REQUIRED`).
 */
export function decideVisionReviewOutcome(
  verdict: VisionReviewVerdict | null,
  contract: LinkContract,
  opts: { minConfidence?: number } = {},
): VisionReviewOutcome {
  if (!verdict) return "UNVERIFIED";
  const minConf = opts.minConfidence ?? MIN_VISION_CONFIDENCE;
  if (verdict.detectedWatermarkOrStockLogo) return "REJECT_AND_REPLACE";
  if (!verdict.matchesContract) return "REJECT_AND_REPLACE";
  if (contract.kind === "IDENTITY") {
    if (IDENTITY_NON_PERSON_TYPES.has(verdict.depictedEntityType)) {
      return "REJECT_AND_REPLACE";
    }
    if (verdict.depictedEntityType === "group_photo" && !verdict.groupPhotoMatchesIdentity) {
      return "REJECT_AND_REPLACE";
    }
  }
  if (verdict.confidence < minConf) return "NEEDS_HUMAN_REVIEW";
  return "RECOMMEND_APPROVE_HUMAN_REQUIRED";
}

/** Downscales large buffers to <= maxLongSide JPEG via sharp to minimize multimodal token cost. */
export async function prepareVisionThumbnail(
  buffer: Buffer,
  mimeType: string,
  maxLongSide = VISION_THUMBNAIL_MAX_LONG_SIDE_PX,
): Promise<VisionImageInput> {
  const safeMime = (["image/jpeg", "image/png", "image/webp", "image/gif"].includes(mimeType)
    ? mimeType
    : "image/jpeg") as VisionImageInput["mimeType"];
  try {
    const sharpMod = await import("sharp");
    const sharp = sharpMod.default;
    const resized = await sharp(buffer)
      .rotate()
      .resize({ width: maxLongSide, height: maxLongSide, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 82, mozjpeg: true })
      .toBuffer();
    return { buffer: resized, mimeType: "image/jpeg" };
  } catch {
    return { buffer, mimeType: safeMime };
  }
}

type MemoryRow = {
  requestId: string;
  cacheKey: string;
  provider: string;
  model: string;
  status: VisionReservationStatus;
  reservedUsd: number;
  committedUsd: number | null;
  errorKind: string | null;
  leaseExpiresAtMs: number | null;
  updatedAtIso: string;
};

/**
 * Concurrency-safe in-memory implementation mirroring the exact PostgreSQL RPC
 * semantics (`pg_advisory_xact_lock` simulated via per-request promise chain).
 */
export function memoryAtomicVisionBudgetStore(): AtomicVisionBudgetStore & { rows(): MemoryRow[] } {
  const table = new Map<string, MemoryRow>();
  const locks = new Map<string, Promise<void>>();
  const keyOf = (requestId: string, cacheKey: string) => `${requestId}::${cacheKey}`;

  async function withLock<T>(requestId: string, fn: () => Promise<T>): Promise<T> {
    const prev = locks.get(requestId) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((res) => { release = res; });
    locks.set(requestId, prev.then(() => next));
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  function exposure(requestId: string): { usedCount: number; usedUsd: number } {
    let usedCount = 0;
    let usedUsd = 0;
    for (const r of table.values()) {
      if (r.requestId !== requestId) continue;
      if (r.status === "RESERVED" || r.status === "COMMITTED" || r.status === "UNCERTAIN" || r.status === "ABANDONED_UNCERTAIN") {
        usedCount++;
        usedUsd += r.committedUsd ?? r.reservedUsd;
      }
    }
    return { usedCount, usedUsd: Number(usedUsd.toFixed(6)) };
  }

  return {
    rows: () => [...table.values()].map((r) => ({ ...r })),
    async tryReserve(input) {
      return withLock(input.requestId, async () => {
        if (input.reserveUsd > input.config.maxCostPerImageUsd) {
          return { admit: false, reason: "PER_IMAGE_CAP_EXCEEDED" };
        }
        const k = keyOf(input.requestId, input.cacheKey);
        const existing = table.get(k);
        if (existing) {
          if (existing.status === "COMMITTED") return { admit: false, reason: "ALREADY_COMMITTED", status: existing.status };
          if (existing.status === "UNCERTAIN" || existing.status === "ABANDONED_UNCERTAIN") {
            return { admit: false, reason: "BILLING_UNCERTAIN", status: existing.status };
          }
          if (existing.status === "RESERVED") return { admit: false, reason: "IN_FLIGHT", status: existing.status };
        }
        const { usedCount, usedUsd } = exposure(input.requestId);
        if (usedCount >= input.config.maxImagesPerDocumentary) {
          return { admit: false, reason: "MAX_IMAGES_EXCEEDED", usedCount, usedUsd };
        }
        if (usedUsd + input.reserveUsd > input.config.maxTotalVisionUsd + 1e-9) {
          return { admit: false, reason: "MAX_TOTAL_USD_EXCEEDED", usedCount, usedUsd };
        }
        const nowMs = Date.parse(input.nowIso ?? new Date().toISOString());
        const leaseMs = nowMs + (input.config.leaseSeconds ?? 900) * 1000;
        const nowIso = new Date(nowMs).toISOString();
        table.set(k, {
          requestId: input.requestId,
          cacheKey: input.cacheKey,
          provider: input.provider,
          model: input.model,
          status: "RESERVED",
          reservedUsd: input.reserveUsd,
          committedUsd: null,
          errorKind: null,
          leaseExpiresAtMs: leaseMs,
          updatedAtIso: nowIso,
        });
        return {
          admit: true,
          usedCount: usedCount + 1,
          usedUsd: Number((usedUsd + input.reserveUsd).toFixed(6)),
          leaseExpiresAt: new Date(leaseMs).toISOString(),
        };
      });
    },
    async settle(input) {
      return withLock(input.requestId, async () => {
        const row = table.get(keyOf(input.requestId, input.cacheKey));
        if (!row || (row.status !== "RESERVED" && row.status !== "UNCERTAIN" && row.status !== "ABANDONED_UNCERTAIN")) return false;
        row.status = "COMMITTED";
        row.committedUsd = Math.max(0, Number(input.actualUsd.toFixed(6)));
        row.errorKind = null;
        row.leaseExpiresAtMs = null;
        row.updatedAtIso = input.nowIso ?? new Date().toISOString();
        return true;
      });
    },
    async releaseUnbilled(input) {
      return withLock(input.requestId, async () => {
        const row = table.get(keyOf(input.requestId, input.cacheKey));
        if (!row || row.status !== "RESERVED") return false;
        row.status = "RELEASED";
        row.committedUsd = 0;
        row.errorKind = input.errorKind;
        row.leaseExpiresAtMs = null;
        row.updatedAtIso = input.nowIso ?? new Date().toISOString();
        return true;
      });
    },
    async markUncertain(input) {
      return withLock(input.requestId, async () => {
        const row = table.get(keyOf(input.requestId, input.cacheKey));
        if (!row || row.status !== "RESERVED") return false;
        row.status = "UNCERTAIN";
        row.errorKind = input.errorKind;
        row.leaseExpiresAtMs = null;
        row.updatedAtIso = input.nowIso ?? new Date().toISOString();
        return true;
      });
    },
    async reclaimAbandoned(input) {
      return withLock(input.requestId, async () => {
        const nowMs = Date.parse(input.nowIso ?? new Date().toISOString());
        let reclaimed = 0;
        for (const row of table.values()) {
          if (row.requestId !== input.requestId) continue;
          if (row.status === "RESERVED" && row.leaseExpiresAtMs !== null && row.leaseExpiresAtMs < nowMs) {
            row.status = "ABANDONED_UNCERTAIN";
            row.errorKind = "lease_expired";
            row.leaseExpiresAtMs = null;
            row.updatedAtIso = new Date(nowMs).toISOString();
            reclaimed++;
          }
        }
        return reclaimed;
      });
    },
    async snapshot(requestId) {
      return withLock(requestId, async () => {
        let totalExposureUsd = 0;
        let committedUsd = 0;
        let reservedUsd = 0;
        let uncertainUsd = 0;
        let committedCount = 0;
        let reservedCount = 0;
        let uncertainCount = 0;
        let releasedCount = 0;
        for (const row of table.values()) {
          if (row.requestId !== requestId) continue;
          if (row.status === "COMMITTED") {
            committedCount++;
            committedUsd += row.committedUsd ?? 0;
            totalExposureUsd += row.committedUsd ?? 0;
          } else if (row.status === "RESERVED") {
            reservedCount++;
            reservedUsd += row.reservedUsd;
            totalExposureUsd += row.reservedUsd;
          } else if (row.status === "UNCERTAIN" || row.status === "ABANDONED_UNCERTAIN") {
            uncertainCount++;
            uncertainUsd += row.reservedUsd;
            totalExposureUsd += row.reservedUsd;
          } else if (row.status === "RELEASED") {
            releasedCount++;
          }
        }
        const r = (n: number) => Number(n.toFixed(6));
        return {
          requestId,
          totalExposureUsd: r(totalExposureUsd),
          committedUsd: r(committedUsd),
          reservedUsd: r(reservedUsd),
          uncertainUsd: r(uncertainUsd),
          committedCount,
          reservedCount,
          uncertainCount,
          releasedCount,
        };
      });
    },
  };
}

export function memoryVisionReviewCacheStore(
  initial: Record<string, VisionReviewRecord> = {},
): VisionReviewCacheStore & { all(): Record<string, VisionReviewRecord> } {
  let data: Record<string, VisionReviewRecord> = structuredClone(initial);
  let chain: Promise<void> = Promise.resolve();
  const serialize = async <T>(fn: () => Promise<T>): Promise<T> => {
    const prev = chain;
    let release!: () => void;
    chain = new Promise<void>((res) => { release = res; });
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  };
  return {
    async load() { return structuredClone(data); },
    async save(next) { await serialize(async () => { data = structuredClone(next); }); },
    async merge(key, record) {
      await serialize(async () => {
        data = { ...data, [key]: structuredClone(record) };
      });
    },
    all() { return structuredClone(data); },
  };
}

export type VisionReviewDeps = {
  requestId: string;
  /** Ordered list of compatible multimodal providers (primary first, controlled fallbacks after). */
  providers: VisionReviewProvider[];
  cache: VisionReviewCacheStore;
  budgetStore: AtomicVisionBudgetStore;
  budgetConfig?: VisionBudgetConfig;
  runGuarded?: <T>(
    spec: {
      projectId: string;
      shotId: string;
      provider: string;
      model: string;
      method: string;
      inputFingerprint: unknown;
      reservedUsd: number;
    },
    call: () => Promise<{ result: T; costUsd: number; resultRef: string }>,
  ) => Promise<{ result: T; costUsd: number; reused: boolean }>;
  topicContext?: string;
  enabled?: boolean;
  now?: () => string;
  maxTokens?: number;
  minConfidence?: number;
};

export type VisionReviewCallResult =
  | { status: "REVIEWED"; record: VisionReviewRecord; cacheHit: boolean; costUsd: number; attemptedProviders: string[] }
  | { status: "DISABLED"; reason: string; cacheHit: false; costUsd: 0 }
  | { status: "BUDGET_EXCEEDED"; reason: string; cacheHit: false; costUsd: 0 }
  | { status: "PROVIDER_UNAVAILABLE"; reason: string; cacheHit: false; costUsd: 0; billingUncertain: boolean; attemptedProviders: string[] };

/**
 * Evaluates a single image's pixels using:
 * 1. Full contextual cache lookup FIRST (USD 0).
 * 2. Ordered provider chain with resilient error handling:
 *    - 401/403/429/not_configured -> release reservation, fall back to next provider.
 *    - 5xx/timeout -> mark UNCERTAIN (held in cap, NEVER double-billed/retried blindly), return degraded status.
 * 3. Fail-closed strict JSON parsing & legitimate-text-aware policy decision.
 */
export async function reviewAssetPixelsWithVision(
  input: {
    assetId: string;
    buffer: Buffer;
    mimeType: string;
    contract: LinkContract;
    assetTitle?: string;
  },
  deps: VisionReviewDeps,
): Promise<VisionReviewCallResult> {
  const cKey = canonicalContractKey(input.contract);
  const proposition = contractProposition(input.contract);
  const topicContext = deps.topicContext ?? "";
  const sha = sha256Hex(input.buffer);
  const config = deps.budgetConfig ?? resolveVisionBudgetConfig();
  const now = deps.now ?? (() => new Date().toISOString());

  // 1. Check contextual cache for any configured provider (USD 0, works even when live disabled).
  const cacheMap = await deps.cache.load();
  for (const prov of deps.providers) {
    const k = visionCacheKey({
      assetSha256: sha,
      contractKey: cKey,
      proposition,
      topicContext,
      provider: prov.name,
      model: prov.model,
    });
    const hit = cacheMap[k];
    if (hit) {
      return {
        status: "REVIEWED",
        record: { ...hit, autoApproved: false },
        cacheHit: true,
        costUsd: 0,
        attemptedProviders: [],
      };
    }
  }

  // 2. Live execution gate (default OFF until owner enables VISION_REVIEW_ENABLED=true).
  if (!(deps.enabled ?? isVisionReviewEnabled())) {
    return { status: "DISABLED", reason: "VISION_REVIEW_ENABLED no está habilitado (USD 0)", cacheHit: false, costUsd: 0 };
  }

  const available = deps.providers.filter((p) => p.isAvailable());
  if (available.length === 0) {
    return {
      status: "PROVIDER_UNAVAILABLE",
      reason: "ningún proveedor multimodal con credenciales válidas está disponible",
      cacheHit: false,
      costUsd: 0,
      billingUncertain: false,
      attemptedProviders: [],
    };
  }

  const thumb = await prepareVisionThumbnail(input.buffer, input.mimeType);
  const prompt = buildVisionReviewPrompt(input.contract, {
    topicContext,
    assetTitle: input.assetTitle,
  });
  const maxTokens = deps.maxTokens ?? 360;
  const attemptedProviders: string[] = [];
  let lastError: VisionProviderError | null = null;

  for (const provider of available) {
    const key = visionCacheKey({
      assetSha256: sha,
      contractKey: cKey,
      proposition,
      topicContext,
      provider: provider.name,
      model: provider.model,
    });

    const reserve = await deps.budgetStore.tryReserve({
      requestId: deps.requestId,
      cacheKey: key,
      provider: provider.name,
      model: provider.model,
      reserveUsd: config.maxCostPerImageUsd,
      config,
      nowIso: now(),
    });
    if (!reserve.admit) {
      if (reserve.reason === "MAX_IMAGES_EXCEEDED" || reserve.reason === "MAX_TOTAL_USD_EXCEEDED" || reserve.reason === "PER_IMAGE_CAP_EXCEEDED") {
        return {
          status: "BUDGET_EXCEEDED",
          reason: `presupuesto de visión agotado (${reserve.reason}: ${reserve.usedCount ?? 0}/${config.maxImagesPerDocumentary} imgs, $${reserve.usedUsd ?? 0}/$${config.maxTotalVisionUsd})`,
          cacheHit: false,
          costUsd: 0,
        };
      }
      if (reserve.reason === "BILLING_UNCERTAIN" || reserve.reason === "IN_FLIGHT") {
        return {
          status: "PROVIDER_UNAVAILABLE",
          reason: `operación previa en estado ${reserve.status ?? reserve.reason} — no se duplica llamada`,
          cacheHit: false,
          costUsd: 0,
          billingUncertain: true,
          attemptedProviders,
        };
      }
      continue;
    }

    attemptedProviders.push(`${provider.name}:${provider.model}`);
    const invoke = async (): Promise<{ result: VisionProviderResult; costUsd: number; resultRef: string }> => {
      const res = await provider.reviewImage({
        image: thumb,
        prompt,
        maxTokens,
        maxCostUsd: config.maxCostPerImageUsd,
      });
      return { result: res, costUsd: res.costUsd, resultRef: `vision-review:${key}` };
    };

    try {
      let providerResult: VisionProviderResult;
      let actualCostUsd = 0;
      let reusedFromLedger = false;

      if (deps.runGuarded) {
        const guarded = await deps.runGuarded(
          {
            projectId: deps.requestId,
            shotId: `vision:${sha.slice(0, 12)}:${key.slice(0, 12)}`,
            provider: provider.name,
            model: provider.model,
            method: "vision_review",
            inputFingerprint: {
              assetSha256: sha,
              contractKey: cKey,
              propositionNormalized: normalizeContextText(proposition),
              topicContextNormalized: normalizeContextText(topicContext),
              provider: provider.name,
              model: provider.model,
              promptVersion: VISION_PROMPT_VERSION,
              evaluatorVersion: VISION_EVALUATOR_VERSION,
              processingVersion: VISION_PROCESSING_VERSION,
            },
            reservedUsd: config.maxCostPerImageUsd,
          },
          invoke,
        );
        providerResult = guarded.result;
        actualCostUsd = guarded.reused ? 0 : guarded.costUsd;
        reusedFromLedger = guarded.reused;
      } else {
        const direct = await invoke();
        providerResult = direct.result;
        actualCostUsd = direct.costUsd;
      }

      const parsed = parseVisionReviewResponse(providerResult.rawText);
      const outcome = parsed.ok
        ? decideVisionReviewOutcome(parsed.verdict, input.contract, { minConfidence: deps.minConfidence })
        : "UNVERIFIED";

      const record: VisionReviewRecord = {
        cacheKey: key,
        requestId: deps.requestId,
        assetId: input.assetId,
        assetSha256: sha,
        contractKey: cKey,
        propositionNormalized: normalizeContextText(proposition),
        topicContextNormalized: normalizeContextText(topicContext),
        promptVersion: VISION_PROMPT_VERSION,
        evaluatorVersion: VISION_EVALUATOR_VERSION,
        processingVersion: VISION_PROCESSING_VERSION,
        provider: provider.name,
        model: providerResult.model,
        outcome,
        autoApproved: false,
        verdict: parsed.ok ? parsed.verdict : null,
        ...(parsed.ok ? {} : { parseError: parsed.error }),
        usage: providerResult.usage,
        costUsd: actualCostUsd,
        reviewedAt: now(),
      };

      if (deps.budgetStore.settleAndCache) {
        await deps.budgetStore.settleAndCache({
          requestId: deps.requestId,
          cacheKey: key,
          actualUsd: actualCostUsd,
          record,
          nowIso: now(),
        });
      } else {
        if (deps.cache.merge) {
          await deps.cache.merge(key, record);
        } else {
          const freshMap = await deps.cache.load();
          await deps.cache.save({ ...freshMap, [key]: record });
        }
        await deps.budgetStore.settle({ requestId: deps.requestId, cacheKey: key, actualUsd: actualCostUsd, nowIso: now() });
      }

      return {
        status: "REVIEWED",
        record,
        cacheHit: reusedFromLedger,
        costUsd: actualCostUsd,
        attemptedProviders,
      };
    } catch (err) {
      const classified = classifyVisionError(err);
      lastError = classified;
      if (classified.billingUncertain) {
        // Hold reservation in UNCERTAIN state so cap accounts for it & never double-bills.
        await deps.budgetStore.markUncertain({ requestId: deps.requestId, cacheKey: key, errorKind: classified.kind, nowIso: now() });
        return {
          status: "PROVIDER_UNAVAILABLE",
          reason: `${provider.name}: ${classified.kind} (${classified.message}) — costo incierto, no se reintenta`,
          cacheHit: false,
          costUsd: 0,
          billingUncertain: true,
          attemptedProviders,
        };
      }
      // Provably unbilled (401/403/429/not_configured): release slot and try next compatible fallback provider.
      await deps.budgetStore.releaseUnbilled({ requestId: deps.requestId, cacheKey: key, errorKind: classified.kind, nowIso: now() });
    }
  }

  return {
    status: "PROVIDER_UNAVAILABLE",
    reason: lastError ? `${lastError.kind}: ${lastError.message}` : "todos los proveedores de visión fallaron",
    cacheHit: false,
    costUsd: 0,
    billingUncertain: false,
    attemptedProviders,
  };
}

export type VisionCandidate = {
  asset: CuratableAsset;
  downloadBuffer: () => Promise<Buffer>;
};

export type VisionRejectedCandidate = {
  assetId: string;
  stage: "metadata" | "vision" | "budget" | "download";
  reason: string;
  costUsd: number;
};

export type VisionSubstitutionResult =
  | {
      status: "RECOMMENDED";
      autoApproved: false;
      selected: CuratableAsset;
      review: VisionReviewRecord;
      substitutedCount: number;
      rejected: VisionRejectedCandidate[];
      totalCostUsd: number;
      visionCalls: number;
      cacheHits: number;
    }
  | {
      status: "NO_VERIFIED_CANDIDATE";
      autoApproved: false;
      providerDegraded?: boolean;
      rejected: VisionRejectedCandidate[];
      totalCostUsd: number;
      visionCalls: number;
      cacheHits: number;
    };

export async function selectAndVerifyCandidateWithVision(
  candidates: VisionCandidate[],
  contract: LinkContract,
  deps: VisionReviewDeps,
): Promise<VisionSubstitutionResult> {
  const rejected: VisionRejectedCandidate[] = [];
  let totalCostUsd = 0;
  let visionCalls = 0;
  let cacheHits = 0;

  const eligible: Array<{ candidate: VisionCandidate; score: number }> = [];
  for (const candidate of candidates) {
    const semReasons = validateSemanticContractMatch(candidate.asset, contract, { topicContext: deps.topicContext });
    const creditCheck = candidate.asset.creditText ? validateCreditText(candidate.asset.creditText) : null;
    if (candidate.asset.rights.kind === "CC_BY" && (!creditCheck || !creditCheck.valid)) {
      rejected.push({
        assetId: candidate.asset.id,
        stage: "metadata",
        reason: `CC BY sin atribución válida: ${creditCheck && !creditCheck.valid ? creditCheck.reason : "ausente"}`,
        costUsd: 0,
      });
      continue;
    }
    if (creditCheck && !creditCheck.valid) {
      rejected.push({ assetId: candidate.asset.id, stage: "metadata", reason: `crédito inválido: ${creditCheck.reason}`, costUsd: 0 });
      continue;
    }
    if (semReasons.length > 0) {
      rejected.push({ assetId: candidate.asset.id, stage: "metadata", reason: semReasons.join("; "), costUsd: 0 });
      continue;
    }
    const score = scoreCommonsProposalForContract(
      {
        title: candidate.asset.id,
        description: candidate.asset.description,
        categories: candidate.asset.categories,
        depicts: candidate.asset.depicts,
        attribution: candidate.asset.creditText,
        creator: candidate.asset.creator,
      },
      contract,
      { topicContext: deps.topicContext },
    );
    eligible.push({ candidate, score });
  }
  eligible.sort((a, b) => b.score - a.score);

  let visionRejections = 0;
  let providerDegraded = false;
  for (const { candidate } of eligible) {
    let buffer: Buffer;
    try {
      buffer = await candidate.downloadBuffer();
    } catch (err) {
      rejected.push({
        assetId: candidate.asset.id,
        stage: "download",
        reason: err instanceof Error ? err.message : "error descargando candidato",
        costUsd: 0,
      });
      continue;
    }

    const res = await reviewAssetPixelsWithVision(
      {
        assetId: candidate.asset.id,
        buffer,
        mimeType: candidate.asset.mime,
        contract,
        assetTitle: candidate.asset.id,
      },
      deps,
    );

    if (res.status === "BUDGET_EXCEEDED" || res.status === "DISABLED" || res.status === "PROVIDER_UNAVAILABLE") {
      providerDegraded = res.status === "PROVIDER_UNAVAILABLE";
      rejected.push({ assetId: candidate.asset.id, stage: "budget", reason: res.reason, costUsd: 0 });
      break;
    }

    totalCostUsd = Number((totalCostUsd + res.costUsd).toFixed(6));
    if (res.cacheHit) cacheHits++;
    else visionCalls++;

    if (res.record.outcome === "RECOMMEND_APPROVE_HUMAN_REQUIRED") {
      return {
        status: "RECOMMENDED",
        autoApproved: false,
        selected: candidate.asset,
        review: res.record,
        substitutedCount: visionRejections,
        rejected,
        totalCostUsd,
        visionCalls,
        cacheHits,
      };
    }

    visionRejections++;
    rejected.push({
      assetId: candidate.asset.id,
      stage: "vision",
      reason: res.record.parseError ?? res.record.verdict?.reason ?? res.record.outcome,
      costUsd: res.costUsd,
    });
  }

  return {
    status: "NO_VERIFIED_CANDIDATE",
    autoApproved: false,
    ...(providerDegraded ? { providerDegraded: true } : {}),
    rejected,
    totalCostUsd,
    visionCalls,
    cacheHits,
  };
}

export type VisionCostSummary = {
  totalReviews: number;
  freshCalls: number;
  cacheHits: number;
  recommendedCount: number;
  rejectedCount: number;
  needsHumanCount: number;
  unverifiedCount: number;
  totalCostUsd: number;
  savedByCacheUsd: number;
  withinTargetUsd: boolean;
  targetCostUsd: number;
};

export function summarizeVisionCost(
  records: VisionReviewRecord[],
  cacheHits = 0,
  targetCostUsd = VISION_TARGET_COST_PER_DOC_USD,
): VisionCostSummary {
  let recommendedCount = 0;
  let rejectedCount = 0;
  let needsHumanCount = 0;
  let unverifiedCount = 0;
  let totalCostUsd = 0;
  for (const r of records) {
    totalCostUsd += r.costUsd;
    if (r.outcome === "RECOMMEND_APPROVE_HUMAN_REQUIRED") recommendedCount++;
    else if (r.outcome === "REJECT_AND_REPLACE") rejectedCount++;
    else if (r.outcome === "NEEDS_HUMAN_REVIEW") needsHumanCount++;
    else unverifiedCount++;
  }
  const avgCost = records.length > 0 ? totalCostUsd / records.length : 0;
  const roundedTotal = Number(totalCostUsd.toFixed(6));
  return {
    totalReviews: records.length,
    freshCalls: records.length,
    cacheHits,
    recommendedCount,
    rejectedCount,
    needsHumanCount,
    unverifiedCount,
    totalCostUsd: roundedTotal,
    savedByCacheUsd: Number((avgCost * cacheHits).toFixed(6)),
    withinTargetUsd: roundedTotal <= targetCostUsd,
    targetCostUsd,
  };
}

/** Pure profitability projection proving whether a 30-min documentary stays within target/cap before spending. */
export function projectDocumentaryVisionCost(input: {
  contractedImages: number;
  cacheHitRate?: number;
  avgInputTokens?: number;
  avgOutputTokens?: number;
  rates?: VisionPricingRates;
  targetCostUsd?: number;
  safetyCapUsd?: number;
}): {
  freshCalls: number;
  perImageUsd: number;
  projectedTotalUsd: number;
  withinTargetUsd: boolean;
  withinSafetyCapUsd: boolean;
} {
  const hitRate = Math.min(1, Math.max(0, input.cacheHitRate ?? 0));
  const freshCalls = Math.ceil(Math.max(0, input.contractedImages) * (1 - hitRate));
  const perImageUsd = estimateVisionReviewCostUsd(
    { inputTokens: input.avgInputTokens ?? 900, outputTokens: input.avgOutputTokens ?? 130 },
    input.rates ?? DEFAULT_VISION_PRICING,
  );
  const projectedTotalUsd = Number((freshCalls * perImageUsd).toFixed(6));
  const target = input.targetCostUsd ?? VISION_TARGET_COST_PER_DOC_USD;
  const cap = input.safetyCapUsd ?? DEFAULT_VISION_BUDGET.maxTotalVisionUsd;
  return {
    freshCalls,
    perImageUsd,
    projectedTotalUsd,
    withinTargetUsd: projectedTotalUsd <= target,
    withinSafetyCapUsd: projectedTotalUsd <= cap,
  };
}
