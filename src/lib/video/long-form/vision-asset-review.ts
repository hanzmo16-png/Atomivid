/**
 * Pixel-level multimodal vision validation, idempotent caching, hard budget
 * controls, and automatic candidate substitution for Cinematic V6 curated assets.
 *
 * Security & cost invariants:
 * - Auto-approval is STRICTLY DISABLED (`VISION_AUTO_APPROVE_ENABLED = false`)
 *   until accuracy is formally certified against a labeled benchmark. A passing
 *   vision check produces `RECOMMEND_APPROVE_HUMAN_REQUIRED`, never `APPROVED`.
 * - Every live vision call is gated by `VISION_REVIEW_ENABLED === "true"`,
 *   checked against a permanent `(sha256, contractKey, model)` cache FIRST,
 *   bounded by `VisionBudget` (`maxImagesPerDocumentary`, `maxCostPerImageUsd`,
 *   `maxTotalVisionUsd`), and routed through `guardPaidCall()` (`pi_paid_operations`).
 * - Malformed/incomplete model responses fail CLOSED (`UNVERIFIED`), never pass.
 * - Free metadata/credit/semantic checks (`asset-semantics.ts`) run BEFORE any
 *   pixel vision call so obvious bad assets cost USD 0.00.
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
  "document",
  "spacecraft_or_celestial",
  "sports_action",
  "medical_media",
  "transport_media",
  "animal_or_nature",
  "other",
] as const;
export type VisionEntityType = (typeof VISION_ENTITY_TYPES)[number];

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
  detectedTextOrWatermark: boolean;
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

/** Default conservative rates (match `pricing.ts` claude-sonnet-5 audit baseline). */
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

export type VisionReviewRecord = {
  cacheKey: string;
  requestId: string;
  assetId: string;
  assetSha256: string;
  contractKey: string;
  provider: string;
  model: string;
  outcome: VisionReviewOutcome;
  autoApproved: false;
  verdict: VisionReviewVerdict | null;
  parseError?: string;
  usage: VisionTokenUsage;
  costUsd: number;
  reviewedAt: string;
};

export type VisionBudgetConfig = {
  maxImagesPerDocumentary: number;
  maxCostPerImageUsd: number;
  maxTotalVisionUsd: number;
};

export const DEFAULT_VISION_BUDGET: VisionBudgetConfig = {
  maxImagesPerDocumentary: 30,
  maxCostPerImageUsd: 0.02,
  maxTotalVisionUsd: 0.45,
};

export type VisionBudgetState = {
  version: 1;
  requestId: string;
  config: VisionBudgetConfig;
  reservedKeys: Record<string, number>;
  committedKeys: Record<string, number>;
  updatedAtIso: string;
};

export interface VisionBudgetStore {
  load(): Promise<VisionBudgetState | null>;
  save(state: VisionBudgetState): Promise<void>;
}

export interface VisionReviewCacheStore {
  load(): Promise<Record<string, VisionReviewRecord>>;
  save(records: Record<string, VisionReviewRecord>): Promise<void>;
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

function canonicalContractKey(contract: LinkContract): string {
  if (contract.kind === "IDENTITY") {
    return `IDENTITY:${contract.name.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim()}`;
  }
  const src = [...new Set(contract.sourceIds.map((s) => s.trim()).filter(Boolean))].sort().join("+");
  const cl = [...new Set((contract.claimIds ?? []).map((s) => s.trim()).filter(Boolean))].sort().join("+");
  return `EVIDENCE:${src}${cl ? `|${cl}` : ""}`;
}

/** Permanent idempotency key: exact pixel bytes + exact contract + exact model. */
export function visionCacheKey(assetSha256: string, contractKey: string, model: string): string {
  return createHash("sha256")
    .update(`${assetSha256.toLowerCase()}|${contractKey}|${model.trim().toLowerCase()}`)
    .digest("hex");
}

/** Estimates USD cost from token usage (never negative, rounded to 6 decimals). */
export function estimateVisionReviewCostUsd(
  usage: VisionTokenUsage,
  rates: VisionPricingRates = DEFAULT_VISION_PRICING,
): number {
  const input = Math.max(0, Number.isFinite(usage.inputTokens) ? usage.inputTokens : 0);
  const output = Math.max(0, Number.isFinite(usage.outputTokens) ? usage.outputTokens : 0);
  const usd = (input / 1_000_000) * rates.inputUsdPer1MTokens + (output / 1_000_000) * rates.outputUsdPer1MTokens;
  return Number(usd.toFixed(6));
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
          `Contract: IDENTITY — must visually depict the real person "${contract.name}" as a clear portrait/photograph of that person.`,
          `Reject if pixels show a house, building, observatory exterior, statue, monument, plaque, unrelated document/ledger, group photo where the person is not clearly identifiable, sports action for a non-sports documentary, watermark/stock text, or a different person.`,
        ].join("\n")
      : [
          `Contract: EVIDENCE — must visually support the proposition: "${contract.proposition}".`,
          `Reject if pixels show an unrelated subject, medical/sports/transport chart out of domain, generic placeholder diagram without matching labels, watermark/stock logo, or illegible/blank image.`,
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
    '  "detectedTextOrWatermark": boolean (true if intrusive watermark, stock agency logo, or foreign text overlay is present),',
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
  if (typeof parsed.detectedTextOrWatermark !== "boolean") {
    return { ok: false, error: "detectedTextOrWatermark ausente o no booleano" };
  }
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
      detectedTextOrWatermark: parsed.detectedTextOrWatermark,
      issues: parsed.issues.map((i) => i.trim()).filter(Boolean),
      reason: parsed.reason.trim(),
    },
  };
}

const IDENTITY_REJECTED_TYPES: ReadonlySet<VisionEntityType> = new Set([
  "building",
  "place",
  "monument",
  "chart",
  "diagram",
  "document",
  "group_photo",
  "spacecraft_or_celestial",
  "medical_media",
  "transport_media",
  "animal_or_nature",
]);

/**
 * Deterministic policy gate turning a pixel-vision verdict into an action.
 * Auto-approval is strictly forbidden (`VISION_AUTO_APPROVE_ENABLED === false`),
 * so even a high-confidence match returns `RECOMMEND_APPROVE_HUMAN_REQUIRED`.
 */
export function decideVisionReviewOutcome(
  verdict: VisionReviewVerdict | null,
  contract: LinkContract,
  opts: { minConfidence?: number } = {},
): VisionReviewOutcome {
  if (!verdict) return "UNVERIFIED";
  const minConf = opts.minConfidence ?? MIN_VISION_CONFIDENCE;
  if (verdict.detectedTextOrWatermark) return "REJECT_AND_REPLACE";
  if (!verdict.matchesContract) return "REJECT_AND_REPLACE";
  if (contract.kind === "IDENTITY" && IDENTITY_REJECTED_TYPES.has(verdict.depictedEntityType)) {
    return "REJECT_AND_REPLACE";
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

export function memoryVisionBudgetStore(
  initial: VisionBudgetState | null = null,
): VisionBudgetStore & { current(): VisionBudgetState | null } {
  let state = initial ? structuredClone(initial) : null;
  return {
    async load() { return state ? structuredClone(state) : null; },
    async save(next) { state = structuredClone(next); },
    current() { return state ? structuredClone(state) : null; },
  };
}

export function memoryVisionReviewCacheStore(
  initial: Record<string, VisionReviewRecord> = {},
): VisionReviewCacheStore & { all(): Record<string, VisionReviewRecord> } {
  let data: Record<string, VisionReviewRecord> = structuredClone(initial);
  return {
    async load() { return structuredClone(data); },
    async save(next) { data = structuredClone(next); },
    all() { return structuredClone(data); },
  };
}

export class VisionBudget {
  private store: VisionBudgetStore;
  private state: VisionBudgetState;

  private constructor(store: VisionBudgetStore, state: VisionBudgetState) {
    this.store = store;
    this.state = state;
  }

  static async open(
    store: VisionBudgetStore,
    requestId: string,
    config: Partial<VisionBudgetConfig> = {},
  ): Promise<VisionBudget> {
    const merged: VisionBudgetConfig = { ...DEFAULT_VISION_BUDGET, ...config };
    const existing = await store.load();
    const now = new Date().toISOString();
    const state: VisionBudgetState =
      existing && existing.requestId === requestId
        ? {
            ...existing,
            // Never widen an existing documentary vision cap on reopen.
            config: {
              maxImagesPerDocumentary: Math.min(existing.config.maxImagesPerDocumentary, merged.maxImagesPerDocumentary),
              maxCostPerImageUsd: Math.min(existing.config.maxCostPerImageUsd, merged.maxCostPerImageUsd),
              maxTotalVisionUsd: Math.min(existing.config.maxTotalVisionUsd, merged.maxTotalVisionUsd),
            },
            updatedAtIso: now,
          }
        : {
            version: 1,
            requestId,
            config: merged,
            reservedKeys: {},
            committedKeys: {},
            updatedAtIso: now,
          };
    await store.save(state);
    return new VisionBudget(store, state);
  }

  get config(): VisionBudgetConfig {
    return { ...this.state.config };
  }

  spentOrReservedUsd(): number {
    let total = 0;
    const keys = new Set([...Object.keys(this.state.reservedKeys), ...Object.keys(this.state.committedKeys)]);
    for (const k of keys) {
      total += this.state.committedKeys[k] ?? this.state.reservedKeys[k] ?? 0;
    }
    return Number(total.toFixed(6));
  }

  callCount(): number {
    return new Set([...Object.keys(this.state.reservedKeys), ...Object.keys(this.state.committedKeys)]).size;
  }

  async reserve(cacheKey: string, reserveUsd: number): Promise<boolean> {
    if (cacheKey in this.state.committedKeys || cacheKey in this.state.reservedKeys) return true;
    const clamped = Math.max(0, Math.min(reserveUsd, this.state.config.maxCostPerImageUsd));
    if (reserveUsd > this.state.config.maxCostPerImageUsd) return false;
    if (this.callCount() >= this.state.config.maxImagesPerDocumentary) return false;
    if (this.spentOrReservedUsd() + clamped > this.state.config.maxTotalVisionUsd + 1e-9) return false;
    this.state = {
      ...this.state,
      reservedKeys: { ...this.state.reservedKeys, [cacheKey]: clamped },
      updatedAtIso: new Date().toISOString(),
    };
    await this.store.save(this.state);
    return true;
  }

  async settle(cacheKey: string, actualUsd: number): Promise<void> {
    const reserved = { ...this.state.reservedKeys };
    delete reserved[cacheKey];
    this.state = {
      ...this.state,
      reservedKeys: reserved,
      committedKeys: { ...this.state.committedKeys, [cacheKey]: Math.max(0, Number(actualUsd.toFixed(6))) },
      updatedAtIso: new Date().toISOString(),
    };
    await this.store.save(this.state);
  }

  /** Releases only provably unbilled failures before provider acceptance. */
  async release(cacheKey: string): Promise<void> {
    if (cacheKey in this.state.committedKeys) return;
    if (!(cacheKey in this.state.reservedKeys)) return;
    const reserved = { ...this.state.reservedKeys };
    delete reserved[cacheKey];
    this.state = {
      ...this.state,
      reservedKeys: reserved,
      updatedAtIso: new Date().toISOString(),
    };
    await this.store.save(this.state);
  }

  snapshot(): VisionBudgetState {
    return structuredClone(this.state);
  }
}

export type VisionReviewDeps = {
  requestId: string;
  provider: VisionReviewProvider;
  cache: VisionReviewCacheStore;
  budget: VisionBudget;
  /** Optional paid-call ledger wrapper (defaults to guardPaidCall when `ledger` is supplied). */
  runGuarded?: <T>(spec: {
    projectId: string;
    shotId: string;
    provider: string;
    model: string;
    method: string;
    inputFingerprint: unknown;
    reservedUsd: number;
  }, call: () => Promise<{ result: T; costUsd: number; resultRef: string }>) => Promise<{ result: T; costUsd: number; reused: boolean }>;
  topicContext?: string;
  enabled?: boolean;
  now?: () => string;
  maxTokens?: number;
  minConfidence?: number;
};

export type VisionReviewCallResult =
  | { status: "REVIEWED"; record: VisionReviewRecord; cacheHit: boolean; costUsd: number }
  | { status: "DISABLED"; reason: string; cacheHit: false; costUsd: 0 }
  | { status: "BUDGET_EXCEEDED"; reason: string; cacheHit: false; costUsd: 0 }
  | { status: "PROVIDER_UNAVAILABLE"; reason: string; cacheHit: false; costUsd: 0 };

/** Executes a single pixel-level vision review with cache-first idempotency and hard budget gating. */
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
  const sha = sha256Hex(input.buffer);
  const key = visionCacheKey(sha, cKey, deps.provider.model);

  // 1. Always check permanent cache FIRST (USD 0, works even if live calls are disabled).
  const cacheMap = await deps.cache.load();
  const cached = cacheMap[key];
  if (cached) {
    return { status: "REVIEWED", record: { ...cached, autoApproved: false }, cacheHit: true, costUsd: 0 };
  }

  // 2. Live execution gates (default OFF until owner enables VISION_REVIEW_ENABLED=true).
  if (!(deps.enabled ?? isVisionReviewEnabled())) {
    return { status: "DISABLED", reason: "VISION_REVIEW_ENABLED no está habilitado (USD 0)", cacheHit: false, costUsd: 0 };
  }
  if (!deps.provider.isAvailable()) {
    return { status: "PROVIDER_UNAVAILABLE", reason: `proveedor de visión "${deps.provider.name}" no disponible`, cacheHit: false, costUsd: 0 };
  }

  const reserveUsd = deps.budget.config.maxCostPerImageUsd;
  const reserved = await deps.budget.reserve(key, reserveUsd);
  if (!reserved) {
    return {
      status: "BUDGET_EXCEEDED",
      reason: `presupuesto de visión agotado (${deps.budget.callCount()}/${deps.budget.config.maxImagesPerDocumentary} imgs, $${deps.budget.spentOrReservedUsd()}/$${deps.budget.config.maxTotalVisionUsd})`,
      cacheHit: false,
      costUsd: 0,
    };
  }

  const thumb = await prepareVisionThumbnail(input.buffer, input.mimeType);
  const prompt = buildVisionReviewPrompt(input.contract, {
    topicContext: deps.topicContext,
    assetTitle: input.assetTitle,
  });
  const maxTokens = deps.maxTokens ?? 320;
  const now = deps.now ?? (() => new Date().toISOString());

  const invoke = async (): Promise<{ result: VisionProviderResult; costUsd: number; resultRef: string }> => {
    const res = await deps.provider.reviewImage({
      image: thumb,
      prompt,
      maxTokens,
      maxCostUsd: reserveUsd,
    });
    return {
      result: res,
      costUsd: res.costUsd,
      resultRef: `vision-review:${key}`,
    };
  };

  let providerResult: VisionProviderResult;
  let actualCostUsd = 0;
  let reusedFromLedger = false;
  try {
    if (deps.runGuarded) {
      const guarded = await deps.runGuarded(
        {
          projectId: deps.requestId,
          shotId: `vision:${sha.slice(0, 12)}:${key.slice(0, 12)}`,
          provider: deps.provider.name,
          model: deps.provider.model,
          method: "vision_review",
          inputFingerprint: { assetSha256: sha, contractKey: cKey, model: deps.provider.model },
          reservedUsd: reserveUsd,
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
  } catch (err) {
    // Only caller/gate knows whether unbilled; fail closed without auto-retrying here.
    await deps.budget.release(key);
    throw err;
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
    provider: deps.provider.name,
    model: providerResult.model,
    outcome,
    autoApproved: false,
    verdict: parsed.ok ? parsed.verdict : null,
    ...(parsed.ok ? {} : { parseError: parsed.error }),
    usage: providerResult.usage,
    costUsd: actualCostUsd,
    reviewedAt: now(),
  };

  const nextCache = { ...cacheMap, [key]: record };
  await deps.cache.save(nextCache);
  await deps.budget.settle(key, actualCostUsd);

  return {
    status: "REVIEWED",
    record,
    cacheHit: reusedFromLedger,
    costUsd: actualCostUsd,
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
      rejected: VisionRejectedCandidate[];
      totalCostUsd: number;
      visionCalls: number;
      cacheHits: number;
    };

/**
 * Evaluates candidates sequentially with free metadata screening FIRST, then
 * pixel-level multimodal vision. Automatically skips rejected images and
 * substitutes the next ranked valid candidate. Never auto-approves.
 */
export async function selectAndVerifyCandidateWithVision(
  candidates: VisionCandidate[],
  contract: LinkContract,
  deps: VisionReviewDeps,
): Promise<VisionSubstitutionResult> {
  const rejected: VisionRejectedCandidate[] = [];
  let totalCostUsd = 0;
  let visionCalls = 0;
  let cacheHits = 0;

  // 1. Free metadata/credit/semantic screening + ranking (USD 0).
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

  // 2. Pixel-level vision verification with automatic substitution on rejection.
  let visionRejections = 0;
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
};

/** Profitability & reconciliation summary for documentary cost reporting. */
export function summarizeVisionCost(
  records: VisionReviewRecord[],
  cacheHits = 0,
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
  return {
    totalReviews: records.length,
    freshCalls: records.length,
    cacheHits,
    recommendedCount,
    rejectedCount,
    needsHumanCount,
    unverifiedCount,
    totalCostUsd: Number(totalCostUsd.toFixed(6)),
    savedByCacheUsd: Number((avgCost * cacheHits).toFixed(6)),
  };
}
