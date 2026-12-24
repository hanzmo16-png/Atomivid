/**
 * Production bridge wiring `vision-asset-review.ts` into Atomivid's real
 * Long Form pipeline (`produce.ts` -> `shot-executor.ts` -> `stock-selection.ts`):
 * - Atomic PostgreSQL budget reservation RPCs (`pi_vision_budget_*`)
 * - Durable contextual review cache (`{requestId}/state/vision-reviews.json`)
 * - `guardPaidCall()` (`pi_paid_operations` ledger via `supabaseLedgerStore`)
 * - Ordered multimodal provider chain: Anthropic Claude Vision -> Gemini Vision fallback
 *
 * Auto-approval remains strictly disabled (`autoApproved: false`).
 * Live calls remain disabled unless `VISION_REVIEW_ENABLED === "true"`.
 * Read-only preflights, estimates, and audits NEVER invoke live vision calls.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { guardPaidCall } from "@/lib/paid-calls/gate";
import { supabaseLedgerStore } from "@/lib/paid-calls/supabase-ledger-store";
import { createAnthropicVisionProvider, resolveAnthropicVisionPricing } from "@/lib/providers/vision/anthropic-vision";
import { createGeminiVisionProvider, resolveGeminiVisionPricing } from "@/lib/providers/vision/gemini-vision";
import {
  isVisionReviewEnabled,
  resolveVisionBudgetConfig,
  reviewAssetPixelsWithVision,
  selectAndVerifyCandidateWithVision,
  summarizeVisionCost,
  VISION_EVALUATOR_VERSION,
  VISION_PROCESSING_VERSION,
  VISION_PROMPT_VERSION,
  type AtomicVisionBudgetStore,
  type VisionBudgetConfig,
  type VisionBudgetSnapshot,
  type VisionCandidate,
  type VisionCostSummary,
  type VisionReserveDecision,
  type VisionReviewCacheStore,
  type VisionReviewOutcome,
  type VisionReviewProvider,
  type VisionReviewRecord,
  type VisionSubstitutionResult,
} from "./vision-asset-review";
import type { LinkContract } from "./verified-assets";

const BUCKET = "videos";

export const visionReviewsPath = (requestId: string) => `${requestId}/state/vision-reviews.json`;

export function supabaseVisionReviewCacheStore(
  supabase: SupabaseClient,
  requestId: string,
  bucket = BUCKET,
): VisionReviewCacheStore {
  const path = visionReviewsPath(requestId);
  let writeChain: Promise<void> = Promise.resolve();
  const loadUnsafe = async (): Promise<Record<string, VisionReviewRecord>> => {
    const { data, error } = await supabase.storage.from(bucket).download(path);
    if (error || !data) return {};
    try {
      const parsed = JSON.parse(await data.text());
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, VisionReviewRecord>)
        : {};
    } catch {
      return {};
    }
  };
  const saveUnsafe = async (records: Record<string, VisionReviewRecord>) => {
    const { error } = await supabase.storage
      .from(bucket)
      .upload(path, Buffer.from(JSON.stringify(records, null, 1)), {
        contentType: "application/json",
        cacheControl: "0",
        upsert: true,
      });
    if (error) throw new Error(`No se pudo guardar el caché de visión ("${path}"): ${error.message}`);
  };
  return {
    load: loadUnsafe,
    save: saveUnsafe,
    async merge(key, record) {
      const prev = writeChain;
      let release!: () => void;
      writeChain = new Promise<void>((res) => { release = res; });
      await prev;
      try {
        const fresh = await loadUnsafe();
        await saveUnsafe({ ...fresh, [key]: record });
      } finally {
        release();
      }
    },
  };
}

/**
 * Cross-process atomic cache backed by `public.pi_vision_review_cache`
 * (local migration 20261224050000_vision_review_budget.sql — opt-in only via
 * `VISION_CACHE_BACKEND=postgres` after owner approves and applies migration).
 */
export function supabasePostgresVisionReviewCacheStore(
  supabase: SupabaseClient,
  requestId: string,
): VisionReviewCacheStore {
  return {
    async load() {
      const { data, error } = await supabase.rpc("pi_vision_cache_get_all", {
        p_request_id: requestId,
      });
      if (error || !data || typeof data !== "object" || Array.isArray(data)) return {};
      return data as Record<string, VisionReviewRecord>;
    },
    async save(records) {
      for (const [k, rec] of Object.entries(records)) {
        const { error } = await supabase.rpc("pi_vision_cache_upsert", {
          p_request_id: requestId,
          p_cache_key: k,
          p_outcome: rec.outcome,
          p_record: rec,
        });
        if (error) throw new Error(`Postgres vision cache upsert failed ("${k}"): ${error.message}`);
      }
    },
    async merge(key, record) {
      const { error } = await supabase.rpc("pi_vision_cache_upsert", {
        p_request_id: requestId,
        p_cache_key: key,
        p_outcome: record.outcome,
        p_record: record,
      });
      if (error) throw new Error(`Postgres vision cache merge failed ("${key}"): ${error.message}`);
    },
  };
}

export function defaultVisionReviewCacheStore(
  supabase: SupabaseClient,
  requestId: string,
  env: Record<string, string | undefined> = process.env,
): VisionReviewCacheStore {
  return env.VISION_CACHE_BACKEND === "postgres"
    ? supabasePostgresVisionReviewCacheStore(supabase, requestId)
    : supabaseVisionReviewCacheStore(supabase, requestId);
}

/**
 * Atomic PostgreSQL-backed budget store (migration 20261224050000_vision_review_budget.sql).
 * Serializes concurrent workers evaluating different images via `pg_advisory_xact_lock`.
 */
export function supabaseAtomicVisionBudgetStore(supabase: SupabaseClient): AtomicVisionBudgetStore {
  return {
    async tryReserve(input): Promise<VisionReserveDecision> {
      const { data, error } = await supabase.rpc("pi_vision_budget_try_reserve", {
        p_request_id: input.requestId,
        p_cache_key: input.cacheKey,
        p_provider: input.provider,
        p_model: input.model,
        p_reserve_usd: input.reserveUsd,
        p_max_images: input.config.maxImagesPerDocumentary,
        p_max_cost_per_image_usd: input.config.maxCostPerImageUsd,
        p_max_total_usd: input.config.maxTotalVisionUsd,
        p_lease_seconds: input.config.leaseSeconds ?? 900,
      });
      if (error || !data || typeof data !== "object") {
        throw new Error(`Atomic vision budget reserve failed: ${error?.message ?? "empty rpc result"}`);
      }
      return data as VisionReserveDecision;
    },
    async settle(input): Promise<boolean> {
      const { data, error } = await supabase.rpc("pi_vision_budget_settle", {
        p_request_id: input.requestId,
        p_cache_key: input.cacheKey,
        p_actual_usd: input.actualUsd,
      });
      if (error) throw new Error(`Atomic vision budget settle failed: ${error.message}`);
      return Boolean((data as { ok?: boolean } | null)?.ok);
    },
    async settleAndCache(input): Promise<boolean> {
      const { data, error } = await supabase.rpc("pi_vision_budget_settle_and_cache", {
        p_request_id: input.requestId,
        p_cache_key: input.cacheKey,
        p_actual_usd: input.actualUsd,
        p_outcome: input.record.outcome,
        p_record: input.record,
      });
      if (error) throw new Error(`Atomic vision budget settle_and_cache failed: ${error.message}`);
      return Boolean((data as { ok?: boolean } | null)?.ok);
    },
    async releaseUnbilled(input): Promise<boolean> {
      const { data, error } = await supabase.rpc("pi_vision_budget_release", {
        p_request_id: input.requestId,
        p_cache_key: input.cacheKey,
        p_error_kind: input.errorKind,
      });
      if (error) throw new Error(`Atomic vision budget release failed: ${error.message}`);
      return Boolean((data as { ok?: boolean } | null)?.ok);
    },
    async markUncertain(input): Promise<boolean> {
      const { data, error } = await supabase.rpc("pi_vision_budget_mark_uncertain", {
        p_request_id: input.requestId,
        p_cache_key: input.cacheKey,
        p_error_kind: input.errorKind,
      });
      if (error) throw new Error(`Atomic vision budget mark_uncertain failed: ${error.message}`);
      return Boolean((data as { ok?: boolean } | null)?.ok);
    },
    async reclaimAbandoned(input): Promise<number> {
      const { data, error } = await supabase.rpc("pi_vision_budget_reclaim_abandoned", {
        p_request_id: input.requestId,
      });
      if (error) throw new Error(`Atomic vision budget reclaim failed: ${error.message}`);
      return Number((data as { reclaimed?: number } | null)?.reclaimed ?? 0);
    },
    async snapshot(requestId): Promise<VisionBudgetSnapshot> {
      const { data, error } = await supabase.rpc("pi_vision_budget_snapshot", {
        p_request_id: requestId,
      });
      if (error || !data) throw new Error(`Atomic vision budget snapshot failed: ${error?.message ?? "empty"}`);
      return data as VisionBudgetSnapshot;
    },
  };
}

export function defaultVisionProviders(): VisionReviewProvider[] {
  return [
    createAnthropicVisionProvider({ rates: resolveAnthropicVisionPricing() }),
    createGeminiVisionProvider({ rates: resolveGeminiVisionPricing() }),
  ];
}

export type PipelineVisionReviewer = {
  /** Evaluates image bytes before the shot is accepted into the render timeline. */
  review(input: {
    assetId: string;
    buffer: Buffer;
    mimeType: string;
    contract: LinkContract;
    assetTitle?: string;
  }): Promise<{
    allow: boolean;
    status: VisionReviewOutcome | "DISABLED" | "BUDGET_EXCEEDED" | "PROVIDER_UNAVAILABLE";
    reason?: string;
    cacheKey?: string;
    promptVersion?: string;
    evaluatorVersion?: string;
    processingVersion?: string;
    provider?: string;
    model?: string;
    costUsd: number;
    cacheHit: boolean;
    autoApproved: false;
  }>;
  /** Returns true when a previously persisted vision trace matches current evaluator versions. */
  isTraceCurrent(trace: { cacheKey?: string; promptVersion?: string; evaluatorVersion?: string; processingVersion?: string } | undefined): boolean;
};

/**
 * Pipeline hook injected into `ShotExecutionDeps.visionReview` by `produce.ts`.
 * Never throws on provider auth/rate/timeout/budget failures: degrades gracefully
 * without turning unverified assets into approved ones.
 */
export function createPipelineVisionReviewer(
  supabase: SupabaseClient,
  input: {
    requestId: string;
    topicContext: string;
    providers?: VisionReviewProvider[];
    budgetStore?: AtomicVisionBudgetStore;
    cache?: VisionReviewCacheStore;
    budgetConfig?: Partial<VisionBudgetConfig>;
    enabled?: boolean;
  },
): PipelineVisionReviewer {
  const ledger = supabaseLedgerStore(supabase);
  const cache = input.cache ?? defaultVisionReviewCacheStore(supabase, input.requestId);
  const budgetStore = input.budgetStore ?? supabaseAtomicVisionBudgetStore(supabase);
  const budgetConfig = resolveVisionBudgetConfig(process.env, input.budgetConfig);
  const providers = input.providers ?? defaultVisionProviders();
  const enabled = input.enabled ?? isVisionReviewEnabled();

  return {
    isTraceCurrent(trace) {
      return Boolean(
        trace?.cacheKey &&
        trace.promptVersion === VISION_PROMPT_VERSION &&
        trace.evaluatorVersion === VISION_EVALUATOR_VERSION &&
        trace.processingVersion === VISION_PROCESSING_VERSION,
      );
    },
    async review(req) {
      try {
        const res = await reviewAssetPixelsWithVision(req, {
          requestId: input.requestId,
          providers,
          cache,
          budgetStore,
          budgetConfig,
          topicContext: input.topicContext,
          enabled,
          runGuarded: async (spec, call) => {
            const out = await guardPaidCall(ledger, spec, {
              call,
              load: async () => null,
              maxRejectedRetries: 0,
            });
            return { result: out.result, costUsd: out.costUsd, reused: out.reused };
          },
        });
        if (res.status === "REVIEWED") {
          const allow = res.record.outcome !== "REJECT_AND_REPLACE";
          return {
            allow,
            status: res.record.outcome,
            reason: res.record.parseError ?? res.record.verdict?.reason ?? res.record.outcome,
            cacheKey: res.record.cacheKey,
            promptVersion: res.record.promptVersion,
            evaluatorVersion: res.record.evaluatorVersion,
            processingVersion: res.record.processingVersion,
            provider: res.record.provider,
            model: res.record.model,
            costUsd: res.costUsd,
            cacheHit: res.cacheHit,
            autoApproved: false,
          };
        }
        // Disabled / budget exceeded / provider unavailable: do NOT mark approved,
        // do NOT crash documentary — let caller preserve human-verified assets or surface unverified trace.
        return {
          allow: true,
          status: res.status,
          reason: res.reason,
          costUsd: 0,
          cacheHit: false,
          autoApproved: false,
        };
      } catch (err) {
        return {
          allow: true,
          status: "PROVIDER_UNAVAILABLE",
          reason: err instanceof Error ? err.message : "error inesperado en revisión visual",
          costUsd: 0,
          cacheHit: false,
          autoApproved: false,
        };
      }
    },
  };
}

export async function curateContractWithVision(
  supabase: SupabaseClient,
  input: {
    requestId: string;
    contract: LinkContract;
    topicContext: string;
    candidates: VisionCandidate[];
    budgetConfig?: Partial<VisionBudgetConfig>;
    providers?: VisionReviewProvider[];
  },
): Promise<VisionSubstitutionResult> {
  const ledger = supabaseLedgerStore(supabase);
  const cache = defaultVisionReviewCacheStore(supabase, input.requestId);
  const budgetStore = supabaseAtomicVisionBudgetStore(supabase);
  const budgetConfig = resolveVisionBudgetConfig(process.env, input.budgetConfig);
  const providers = input.providers ?? defaultVisionProviders();

  return selectAndVerifyCandidateWithVision(input.candidates, input.contract, {
    requestId: input.requestId,
    providers,
    cache,
    budgetStore,
    budgetConfig,
    topicContext: input.topicContext,
    enabled: isVisionReviewEnabled(),
    runGuarded: async (spec, call) => {
      const out = await guardPaidCall(ledger, spec, {
        call,
        load: async () => null,
        maxRejectedRetries: 0,
      });
      return { result: out.result, costUsd: out.costUsd, reused: out.reused };
    },
  });
}

export async function loadVisionCostSummary(
  supabase: SupabaseClient,
  requestId: string,
  cacheHits = 0,
): Promise<VisionCostSummary> {
  const map = await defaultVisionReviewCacheStore(supabase, requestId).load();
  return summarizeVisionCost(Object.values(map), cacheHits);
}
