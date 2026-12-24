/**
 * Production bridge wiring `vision-asset-review.ts` into Atomivid's existing:
 * - Supabase Storage durable cache (`{requestId}/state/vision-reviews.json`)
 * - Write-ahead vision budget (`{requestId}/state/vision-budget.json`)
 * - `guardPaidCall()` (`pi_paid_operations` ledger via `supabaseLedgerStore`)
 * - Anthropic multimodal provider (`createAnthropicVisionProvider`)
 * - Profitability reconciliation summary (`visionCostLedgerSummary`)
 *
 * Auto-approval remains strictly disabled (`autoApproved: false`).
 * Live calls remain disabled unless `VISION_REVIEW_ENABLED === "true"`.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { guardPaidCall } from "@/lib/paid-calls/gate";
import { supabaseLedgerStore } from "@/lib/paid-calls/supabase-ledger-store";
import { createAnthropicVisionProvider, resolveAnthropicVisionPricing } from "@/lib/providers/vision/anthropic-vision";
import {
  isVisionReviewEnabled,
  selectAndVerifyCandidateWithVision,
  summarizeVisionCost,
  VisionBudget,
  type VisionBudgetConfig,
  type VisionBudgetState,
  type VisionBudgetStore,
  type VisionCandidate,
  type VisionCostSummary,
  type VisionReviewCacheStore,
  type VisionReviewProvider,
  type VisionReviewRecord,
  type VisionSubstitutionResult,
} from "./vision-asset-review";
import type { LinkContract } from "./verified-assets";

const BUCKET = "videos";

export const visionReviewsPath = (requestId: string) => `${requestId}/state/vision-reviews.json`;
export const visionBudgetPath = (requestId: string) => `${requestId}/state/vision-budget.json`;

export function supabaseVisionReviewCacheStore(
  supabase: SupabaseClient,
  requestId: string,
  bucket = BUCKET,
): VisionReviewCacheStore {
  const path = visionReviewsPath(requestId);
  return {
    async load() {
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
    },
    async save(records) {
      const { error } = await supabase.storage
        .from(bucket)
        .upload(path, Buffer.from(JSON.stringify(records, null, 1)), {
          contentType: "application/json",
          cacheControl: "0",
          upsert: true,
        });
      if (error) throw new Error(`No se pudo guardar el caché de visión ("${path}"): ${error.message}`);
    },
  };
}

export function supabaseVisionBudgetStore(
  supabase: SupabaseClient,
  requestId: string,
  bucket = BUCKET,
): VisionBudgetStore {
  const path = visionBudgetPath(requestId);
  return {
    async load() {
      const { data, error } = await supabase.storage.from(bucket).download(path);
      if (error || !data) return null;
      try {
        return JSON.parse(await data.text()) as VisionBudgetState;
      } catch {
        return null;
      }
    },
    async save(state) {
      const { error } = await supabase.storage
        .from(bucket)
        .upload(path, Buffer.from(JSON.stringify(state, null, 2)), {
          contentType: "application/json",
          cacheControl: "0",
          upsert: true,
        });
      if (error) throw new Error(`No se pudo guardar el presupuesto de visión ("${path}"): ${error.message}`);
    },
  };
}

/**
 * Runs free semantic screening + ledger-gated pixel vision + automatic
 * substitution of rejected candidates for one documentary contract.
 */
export async function curateContractWithVision(
  supabase: SupabaseClient,
  input: {
    requestId: string;
    contract: LinkContract;
    topicContext: string;
    candidates: VisionCandidate[];
    budgetConfig?: Partial<VisionBudgetConfig>;
    provider?: VisionReviewProvider;
  },
): Promise<VisionSubstitutionResult> {
  const ledger = supabaseLedgerStore(supabase);
  const cache = supabaseVisionReviewCacheStore(supabase, input.requestId);
  const budget = await VisionBudget.open(
    supabaseVisionBudgetStore(supabase, input.requestId),
    input.requestId,
    input.budgetConfig,
  );
  const provider =
    input.provider ??
    createAnthropicVisionProvider({
      rates: resolveAnthropicVisionPricing(),
    });

  return selectAndVerifyCandidateWithVision(input.candidates, input.contract, {
    requestId: input.requestId,
    provider,
    cache,
    budget,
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

/** Reads persisted vision reviews and returns the profitability/cost roll-up. */
export async function loadVisionCostSummary(
  supabase: SupabaseClient,
  requestId: string,
  cacheHits = 0,
): Promise<VisionCostSummary> {
  const map = await supabaseVisionReviewCacheStore(supabase, requestId).load();
  return summarizeVisionCost(Object.values(map), cacheHits);
}
