import type { createServiceClient } from "@/lib/supabase/service";
import type { PlanId } from "./plans";
import { SupabaseQueryError } from "./checkout-error";

type ServiceClient = ReturnType<typeof createServiceClient>;

export type CheckoutAttemptLease = {
  attemptId: string;
  planId: PlanId;
  priceId: string;
  idempotencyKey: string;
  stripeCustomerId: string | null;
  stripeSessionId: string | null;
  checkoutUrl: string | null;
  lockToken: string;
  fenceVersion: number;
};

export type CheckoutBeginResult =
  | {
      action: "blocked_existing_subscription";
      subscriptionStatus: string;
      stripeCustomerId: string | null;
    }
  | {
      action: "busy";
      attemptId: string;
      planId: string;
      priceId: string;
      status: string;
    }
  | ({ action: "acquired" } & CheckoutAttemptLease)
  | ({ action: "reconcile_uncertain" } & CheckoutAttemptLease)
  | ({ action: "reuse_session" } & CheckoutAttemptLease)
  | ({ action: "switch_plan_expire_first" } & CheckoutAttemptLease);

export type FencedMutationResult = {
  ok: boolean;
  reason?: string;
  safeToExpire?: boolean;
};

export type CheckoutPersistenceStore = {
  beginAttempt: (input: {
    userId: string;
    planId: PlanId;
    priceId: string;
    leaseSeconds?: number;
  }) => Promise<CheckoutBeginResult>;
  extendLease: (input: {
    attemptId: string;
    userId: string;
    lockToken: string;
    fenceVersion: number;
    leaseSeconds?: number;
    stripeCustomerId?: string | null;
  }) => Promise<FencedMutationResult>;
  recordSession: (input: {
    attemptId: string;
    userId: string;
    lockToken: string;
    fenceVersion: number;
    stripeCustomerId: string | null;
    stripeSessionId: string;
    checkoutUrl: string;
  }) => Promise<FencedMutationResult>;
  transitionAttempt: (input: {
    attemptId: string;
    userId: string;
    lockToken: string;
    fenceVersion: number;
    nextStatus: "uncertain" | "completed" | "expired" | "failed" | "session_created";
    errorCode?: string | null;
    stripeCustomerId?: string | null;
  }) => Promise<FencedMutationResult>;
};

export type WebhookClaimResult =
  | { outcome: "claimed" | "reclaimed"; claimToken: string; attemptCount: number }
  | { outcome: "duplicate"; status: string; attemptCount: number }
  | { outcome: "in_progress"; attemptCount: number };

export type WebhookApplyResult = {
  applied: boolean;
  reason: string;
};

export type WebhookPersistenceStore = {
  claimEvent: (input: {
    eventId: string;
    eventType: string;
    leaseSeconds?: number;
  }) => Promise<WebhookClaimResult>;
  applySubscription: (input: {
    eventId: string;
    claimToken: string;
    userId: string;
    stripeCustomerId: string;
    stripeSubscriptionId: string;
    status: string;
    priceId: string | null;
    currentPeriodEnd: string | null;
    cancelAtPeriodEnd: boolean;
  }) => Promise<WebhookApplyResult>;
  completeEvent: (input: {
    eventId: string;
    claimToken: string;
    action: "processed" | "ignored" | "release";
    errorCode?: string | null;
  }) => Promise<FencedMutationResult>;
};

function parseLeasePayload(raw: Record<string, unknown>): CheckoutAttemptLease {
  return {
    attemptId: String(raw.attempt_id),
    planId: raw.plan_id as PlanId,
    priceId: String(raw.price_id),
    idempotencyKey: String(raw.idempotency_key),
    stripeCustomerId: typeof raw.stripe_customer_id === "string" ? raw.stripe_customer_id : null,
    stripeSessionId: typeof raw.stripe_session_id === "string" ? raw.stripe_session_id : null,
    checkoutUrl: typeof raw.checkout_url === "string" ? raw.checkout_url : null,
    lockToken: String(raw.lock_token),
    fenceVersion: Number(raw.fence_version),
  };
}

export function parseCheckoutBeginResult(raw: unknown): CheckoutBeginResult {
  if (!raw || typeof raw !== "object") {
    throw new SupabaseQueryError("INVALID_RPC_PAYLOAD");
  }
  const obj = raw as Record<string, unknown>;
  const action = String(obj.action ?? "");
  if (action === "blocked_existing_subscription") {
    return {
      action,
      subscriptionStatus: String(obj.subscription_status ?? "unknown"),
      stripeCustomerId: typeof obj.stripe_customer_id === "string" ? obj.stripe_customer_id : null,
    };
  }
  if (action === "busy") {
    return {
      action,
      attemptId: String(obj.attempt_id ?? ""),
      planId: String(obj.plan_id ?? ""),
      priceId: String(obj.price_id ?? ""),
      status: String(obj.status ?? "acquiring"),
    };
  }
  if (
    action === "acquired" ||
    action === "reconcile_uncertain" ||
    action === "reuse_session" ||
    action === "switch_plan_expire_first"
  ) {
    return { action, ...parseLeasePayload(obj) };
  }
  throw new SupabaseQueryError("UNKNOWN_CHECKOUT_RPC_ACTION");
}

export function parseFencedMutationResult(raw: unknown): FencedMutationResult {
  if (!raw || typeof raw !== "object") {
    throw new SupabaseQueryError("INVALID_RPC_PAYLOAD");
  }
  const obj = raw as Record<string, unknown>;
  return {
    ok: Boolean(obj.ok),
    reason: typeof obj.reason === "string" ? obj.reason : undefined,
    safeToExpire: typeof obj.safe_to_expire === "boolean" ? obj.safe_to_expire : undefined,
  };
}

export function parseWebhookClaimResult(raw: unknown): WebhookClaimResult {
  if (!raw || typeof raw !== "object") {
    throw new SupabaseQueryError("INVALID_RPC_PAYLOAD");
  }
  const obj = raw as Record<string, unknown>;
  const outcome = String(obj.outcome ?? "");
  const attemptCount = Number(obj.attempt_count ?? 1);
  if (outcome === "claimed" || outcome === "reclaimed") {
    return { outcome, claimToken: String(obj.claim_token), attemptCount };
  }
  if (outcome === "duplicate") {
    return { outcome, status: String(obj.status ?? "processed"), attemptCount };
  }
  if (outcome === "in_progress") {
    return { outcome, attemptCount };
  }
  throw new SupabaseQueryError("UNKNOWN_WEBHOOK_CLAIM_OUTCOME");
}

export function parseWebhookApplyResult(raw: unknown): WebhookApplyResult {
  if (!raw || typeof raw !== "object") {
    throw new SupabaseQueryError("INVALID_RPC_PAYLOAD");
  }
  const obj = raw as Record<string, unknown>;
  return {
    applied: Boolean(obj.applied),
    reason: String(obj.reason ?? "unknown"),
  };
}

export function createSupabaseCheckoutStore(service: ServiceClient): CheckoutPersistenceStore {
  return {
    async beginAttempt({ userId, planId, priceId, leaseSeconds = 30 }) {
      const { data, error } = await service.rpc("billing_checkout_begin", {
        p_user_id: userId,
        p_plan_id: planId,
        p_price_id: priceId,
        p_lease_seconds: leaseSeconds,
      });
      if (error) throw new SupabaseQueryError(error.code);
      return parseCheckoutBeginResult(data);
    },

    async extendLease({ attemptId, userId, lockToken, fenceVersion, leaseSeconds = 30, stripeCustomerId = null }) {
      const { data, error } = await service.rpc("billing_checkout_extend_lease", {
        p_attempt_id: attemptId,
        p_user_id: userId,
        p_lock_token: lockToken,
        p_fence_version: fenceVersion,
        p_lease_seconds: leaseSeconds,
        p_stripe_customer_id: stripeCustomerId,
      });
      if (error) throw new SupabaseQueryError(error.code);
      return parseFencedMutationResult(data);
    },

    async recordSession({ attemptId, userId, lockToken, fenceVersion, stripeCustomerId, stripeSessionId, checkoutUrl }) {
      const { data, error } = await service.rpc("billing_checkout_record_session", {
        p_attempt_id: attemptId,
        p_user_id: userId,
        p_lock_token: lockToken,
        p_fence_version: fenceVersion,
        p_stripe_customer_id: stripeCustomerId,
        p_stripe_session_id: stripeSessionId,
        p_checkout_url: checkoutUrl,
      });
      if (error) throw new SupabaseQueryError(error.code);
      return parseFencedMutationResult(data);
    },

    async transitionAttempt({ attemptId, userId, lockToken, fenceVersion, nextStatus, errorCode = null, stripeCustomerId = null }) {
      const { data, error } = await service.rpc("billing_checkout_transition", {
        p_attempt_id: attemptId,
        p_user_id: userId,
        p_lock_token: lockToken,
        p_fence_version: fenceVersion,
        p_next_status: nextStatus,
        p_error_code: errorCode,
        p_stripe_customer_id: stripeCustomerId,
      });
      if (error) throw new SupabaseQueryError(error.code);
      return parseFencedMutationResult(data);
    },
  };
}

export function createSupabaseWebhookStore(service: ServiceClient): WebhookPersistenceStore {
  return {
    async claimEvent({ eventId, eventType, leaseSeconds = 60 }) {
      const { data, error } = await service.rpc("billing_webhook_claim_event", {
        p_event_id: eventId,
        p_event_type: eventType,
        p_lease_seconds: leaseSeconds,
      });
      if (error) throw new SupabaseQueryError(error.code);
      return parseWebhookClaimResult(data);
    },

    async applySubscription(input) {
      const { data, error } = await service.rpc("billing_webhook_apply_subscription", {
        p_event_id: input.eventId,
        p_claim_token: input.claimToken,
        p_user_id: input.userId,
        p_stripe_customer_id: input.stripeCustomerId,
        p_stripe_subscription_id: input.stripeSubscriptionId,
        p_status: input.status,
        p_price_id: input.priceId,
        p_current_period_end: input.currentPeriodEnd,
        p_cancel_at_period_end: input.cancelAtPeriodEnd,
      });
      if (error) throw new SupabaseQueryError(error.code);
      return parseWebhookApplyResult(data);
    },

    async completeEvent({ eventId, claimToken, action, errorCode = null }) {
      const { data, error } = await service.rpc("billing_webhook_complete_event", {
        p_event_id: eventId,
        p_claim_token: claimToken,
        p_action: action,
        p_error_code: errorCode,
      });
      if (error) throw new SupabaseQueryError(error.code);
      return parseFencedMutationResult(data);
    },
  };
}
