import { test } from "node:test";
import assert from "node:assert/strict";
import Stripe from "stripe";
import { handleStripeWebhook, type WebhookDependencies } from "./webhook";

const subscription = {
  id: "sub_test", customer: "cus_test", status: "active",
  metadata: { supabase_user_id: "user-test" },
  items: { data: [{ current_period_end: 1800000000, price: { id: "price_test" } }] },
  cancel_at_period_end: false,
} as unknown as Stripe.Subscription;

function fixture(options: { writeError?: boolean; lookupError?: boolean; stale?: boolean; replacement?: boolean } = {}) {
  const sdk = new Stripe("sk_test_local_only");
  const writes: unknown[] = [];
  const marketing: { dedupe_key: string; event: string }[] = [];
  let reads = 0;
  const service = {
    from: (table: string) => table === "marketing_events" ? ({
      upsert: async (value: { dedupe_key: string; event: string }) => { marketing.push(value); return { error: null }; },
    }) : ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({
        data: options.lookupError ? null : { user_id: "user-test" },
        error: options.lookupError ? { code: "08006", message: "private database detail" } : null,
      }) }) }),
      upsert: async (value: unknown) => {
        writes.push(value);
        return { error: options.writeError ? { code: "08006", message: "private database detail" } : null };
      },
      update: (value: unknown) => ({ eq: (key: string, userId: string) => ({
        eq: async (subKey: string, subId: string) => {
          assert.deepEqual([key, userId, subKey, subId], ["user_id", "user-test", "stripe_subscription_id", "sub_test"]);
          if (!options.replacement) writes.push(value);
          return { error: options.writeError ? { code: "08006" } : null };
        },
      }) }),
    }),
  } as unknown as ReturnType<WebhookDependencies["service"]>;
  const deps: WebhookDependencies = {
    stripe: () => ({ webhooks: sdk.webhooks, subscriptions: {
      retrieve: async () => { reads++; return { ...subscription, status: options.stale ? "canceled" : "active" }; },
    } as unknown as Stripe["subscriptions"] }),
    service: () => service,
    webhookSecret: () => "whsec_local_only",
  };
  function request(type = "customer.subscription.updated", metadata = subscription.metadata) {
    const payload = JSON.stringify({ id: "evt_test", type, data: { object: { ...subscription, metadata } } });
    return new Request("https://example.test/api/stripe/webhook", {
      method: "POST", body: payload,
      headers: { "stripe-signature": sdk.webhooks.generateTestHeaderString({ payload, secret: "whsec_local_only" }) },
    });
  }
  return { deps, request, writes, marketing, reads: () => reads };
}

test("a failed subscription write returns 500 so Stripe can redeliver", async () => {
  const f = fixture({ writeError: true });
  const response = await handleStripeWebhook(f.request(), f.deps);
  assert.equal(response.status, 500);
  assert.doesNotMatch(await response.text(), /private database detail/);
});

test("a customer lookup failure is not acknowledged as an unrelated event", async () => {
  const f = fixture({ lookupError: true });
  const response = await handleStripeWebhook(f.request("customer.subscription.updated", {}), f.deps);
  assert.equal(response.status, 500);
  assert.equal(f.writes.length, 0);
});

test("an out-of-order update uses Stripe's current state, not the old event snapshot", async () => {
  const f = fixture({ stale: true });
  const response = await handleStripeWebhook(f.request(), f.deps);
  assert.equal(response.status, 200);
  assert.equal(f.reads(), 1);
  assert.equal((f.writes[0] as { status: string }).status, "canceled");
});

test("invalid signature never accesses the database or subscription API", async () => {
  const f = fixture();
  const response = await handleStripeWebhook(new Request("https://example.test", {
    method: "POST", body: "private body", headers: { "stripe-signature": "invalid" },
  }), f.deps);
  assert.equal(response.status, 400);
  assert.equal(f.writes.length, 0);
  assert.equal(f.reads(), 0);
  assert.doesNotMatch(await response.text(), /private body/);
});

test("a delayed old cancellation does not overwrite a replacement subscription", async () => {
  const f = fixture({ stale: true, replacement: true });
  const response = await handleStripeWebhook(f.request("customer.subscription.deleted"), f.deps);
  assert.equal(response.status, 200);
  assert.equal(f.writes.length, 0);
});

test("repeated active events safely persist the same subscription without creating payments", async () => {
  const f = fixture();
  for (let i = 0; i < 2; i++) assert.equal((await handleStripeWebhook(f.request(), f.deps)).status, 200);
  assert.equal(f.writes.length, 2);
  assert.equal((f.writes[0] as { stripe_subscription_id: string }).stripe_subscription_id, "sub_test");
  // The funnel counts the payment once: every redelivery carries the same dedupe key (unique in the table).
  assert.deepEqual([...new Set(f.marketing.map((m) => m.dedupe_key))], ["payment_confirmed:sub_test"]);
});

test("unsupported events are acknowledged without subscription writes", async () => {
  const f = fixture();
  assert.equal((await handleStripeWebhook(f.request("invoice.created"), f.deps)).status, 200);
  assert.equal(f.writes.length, 0);
  assert.equal(f.reads(), 0);
});

test("missing or non-numeric current_period_end does not crash the webhook with 500", async () => {
  const f = fixture();
  const sdk = new Stripe("sk_test_local_only");
  const subNoPeriod = {
    ...subscription,
    status: "incomplete",
    items: { data: [{ price: { id: "price_test" } }] },
  } as unknown as Stripe.Subscription;
  const deps: WebhookDependencies = {
    ...f.deps,
    stripe: () => ({
      webhooks: sdk.webhooks,
      subscriptions: { retrieve: async () => subNoPeriod } as unknown as Stripe["subscriptions"],
    }),
  };
  const response = await handleStripeWebhook(f.request("customer.subscription.created"), deps);
  assert.equal(response.status, 200);
  assert.equal(f.writes.length, 1);
  assert.equal((f.writes[0] as { current_period_end: string | null }).current_period_end, null);
});

test("webhook secret with surrounding whitespace still verifies Stripe signatures", async () => {
  const f = fixture();
  const deps: WebhookDependencies = {
    ...f.deps,
    webhookSecret: () => "  whsec_local_only\n",
  };
  const response = await handleStripeWebhook(f.request(), deps);
  assert.equal(response.status, 200);
  assert.equal(f.writes.length, 1);
});

test("invoice.payment_failed and invoice.paid synchronize Stripe's live subscription state", async () => {
  const sdk = new Stripe("sk_test_local_only");
  for (const [eventType, liveStatus] of [
    ["invoice.payment_failed", "past_due"],
    ["invoice.paid", "active"],
  ] as const) {
    const f = fixture();
    const deps: WebhookDependencies = {
      ...f.deps,
      stripe: () => ({
        webhooks: sdk.webhooks,
        subscriptions: {
          retrieve: async () => ({ ...subscription, status: liveStatus }),
        } as unknown as Stripe["subscriptions"],
      }),
    };
    const payload = JSON.stringify({
      id: `evt_${eventType}`,
      type: eventType,
      data: {
        object: {
          id: "in_test",
          customer: "cus_test",
          parent: { subscription_details: { subscription: "sub_test" } },
        },
      },
    });
    const req = new Request("https://example.test/api/stripe/webhook", {
      method: "POST",
      body: payload,
      headers: { "stripe-signature": sdk.webhooks.generateTestHeaderString({ payload, secret: "whsec_local_only" }) },
    });
    const response = await handleStripeWebhook(req, deps);
    assert.equal(response.status, 200, eventType);
    assert.equal(f.writes.length, 1, eventType);
    assert.equal((f.writes[0] as { status: string }).status, liveStatus, eventType);
  }
});

test("checkout.session.completed falls back to subscription metadata when client_reference_id is missing", async () => {
  const f = fixture();
  const sdk = new Stripe("sk_test_local_only");
  const payload = JSON.stringify({
    id: "evt_checkout_completed",
    type: "checkout.session.completed",
    data: {
      object: {
        id: "cs_test",
        mode: "subscription",
        client_reference_id: null,
        customer: "cus_test",
        subscription: "sub_test",
      },
    },
  });
  const req = new Request("https://example.test/api/stripe/webhook", {
    method: "POST",
    body: payload,
    headers: { "stripe-signature": sdk.webhooks.generateTestHeaderString({ payload, secret: "whsec_local_only" }) },
  });
  const response = await handleStripeWebhook(req, f.deps);
  assert.equal(response.status, 200);
  assert.equal(f.writes.length, 1);
  assert.equal((f.writes[0] as { user_id: string }).user_id, "user-test");
});

test("a delayed incomplete event for an old attempt never overwrites a live replacement subscription", async () => {
  const sdk = new Stripe("sk_test_local_only");
  const writes: unknown[] = [];
  const service = {
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: { status: "active", stripe_subscription_id: "sub_replacement" },
            error: null,
          }),
        }),
      }),
      upsert: async (value: unknown) => {
        writes.push(value);
        return { error: null };
      },
    }),
  } as unknown as ReturnType<WebhookDependencies["service"]>;
  const incompleteSub = {
    ...subscription,
    id: "sub_old_incomplete",
    status: "incomplete",
  } as unknown as Stripe.Subscription;
  const deps: WebhookDependencies = {
    stripe: () => ({
      webhooks: sdk.webhooks,
      subscriptions: { retrieve: async () => incompleteSub } as unknown as Stripe["subscriptions"],
    }),
    service: () => service,
    webhookSecret: () => "whsec_local_only",
  };
  const payload = JSON.stringify({
    id: "evt_incomplete",
    type: "customer.subscription.created",
    data: { object: incompleteSub },
  });
  const req = new Request("https://example.test/api/stripe/webhook", {
    method: "POST",
    body: payload,
    headers: { "stripe-signature": sdk.webhooks.generateTestHeaderString({ payload, secret: "whsec_local_only" }) },
  });
  const response = await handleStripeWebhook(req, deps);
  assert.equal(response.status, 200);
  assert.equal(writes.length, 0);
});

test("adversarial: delayed past_due, unpaid, or paused from an old subscription never overwrites an active replacement", async () => {
  const sdk = new Stripe("sk_test_local_only");
  for (const staleStatus of ["past_due", "unpaid", "paused"] as const) {
    const writes: unknown[] = [];
    const service = {
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: { status: "active", stripe_subscription_id: "sub_current_active" },
              error: null,
            }),
          }),
        }),
        upsert: async (value: unknown) => {
          writes.push(value);
          return { error: null };
        },
      }),
    } as unknown as ReturnType<WebhookDependencies["service"]>;
    const oldSub = {
      ...subscription,
      id: "sub_old_previous",
      status: staleStatus,
    } as unknown as Stripe.Subscription;
    const deps: WebhookDependencies = {
      stripe: () => ({
        webhooks: sdk.webhooks,
        subscriptions: { retrieve: async () => oldSub } as unknown as Stripe["subscriptions"],
      }),
      service: () => service,
      webhookSecret: () => "whsec_local_only",
    };
    const payload = JSON.stringify({
      id: `evt_old_${staleStatus}`,
      type: "customer.subscription.updated",
      data: { object: oldSub },
    });
    const req = new Request("https://example.test/api/stripe/webhook", {
      method: "POST",
      body: payload,
      headers: { "stripe-signature": sdk.webhooks.generateTestHeaderString({ payload, secret: "whsec_local_only" }) },
    });
    const response = await handleStripeWebhook(req, deps);
    assert.equal(response.status, 200, staleStatus);
    assert.equal(writes.length, 0, `old ${staleStatus} must never overwrite active replacement`);
  }
});

test("adversarial: cross-account userId conflict between checkout session and subscription metadata is rejected without writing", async () => {
  const sdk = new Stripe("sk_test_local_only");
  const writes: unknown[] = [];
  const service = {
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
      upsert: async (value: unknown) => { writes.push(value); return { error: null }; },
    }),
  } as unknown as ReturnType<WebhookDependencies["service"]>;
  const deps: WebhookDependencies = {
    stripe: () => ({
      webhooks: sdk.webhooks,
      subscriptions: {
        retrieve: async () => ({ ...subscription, metadata: { supabase_user_id: "user-B" } }),
      } as unknown as Stripe["subscriptions"],
    }),
    service: () => service,
    webhookSecret: () => "whsec_local_only",
  };
  const payload = JSON.stringify({
    id: "evt_cross_account",
    type: "checkout.session.completed",
    data: {
      object: {
        id: "cs_conflict",
        mode: "subscription",
        client_reference_id: "user-A",
        customer: "cus_test",
        subscription: "sub_test",
      },
    },
  });
  const req = new Request("https://example.test/api/stripe/webhook", {
    method: "POST",
    body: payload,
    headers: { "stripe-signature": sdk.webhooks.generateTestHeaderString({ payload, secret: "whsec_local_only" }) },
  });
  const response = await handleStripeWebhook(req, deps);
  assert.equal(response.status, 200);
  assert.equal(writes.length, 0, "conflicting user IDs must never write cross-account subscription data");
});

test("adversarial: concurrent duplicate deliveries of the same event.id serialize, and partial failure releases claim for retry recovery", async () => {
  const sdk = new Stripe("sk_test_local_only");
  let retrieveCalls = 0;
  let writeAttempts = 0;
  let releaseRetrieve!: () => void;
  const gate = new Promise<void>((resolve) => { releaseRetrieve = resolve; });
  const claimed = new Set<string>();
  const processed = new Set<string>();

  const makeDeps = (failFirstWrite: boolean): WebhookDependencies => ({
    stripe: () => ({
      webhooks: sdk.webhooks,
      subscriptions: {
        retrieve: async () => {
          retrieveCalls++;
          await gate;
          return subscription;
        },
      } as unknown as Stripe["subscriptions"],
    }),
    service: () => ({
      from: (table: string) => table === "marketing_events"
        ? ({ upsert: async () => ({ error: null }) })
        : ({
            select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { user_id: "user-test" }, error: null }) }) }),
            upsert: async () => {
              writeAttempts++;
              if (failFirstWrite && writeAttempts === 1) return { error: { code: "08006" } };
              return { error: null };
            },
          }),
    }) as unknown as ReturnType<WebhookDependencies["service"]>,
    webhookSecret: () => "whsec_local_only",
    eventStore: {
      claimEvent: async (id) => {
        if (claimed.has(id)) return false;
        claimed.add(id);
        return true;
      },
      markEventProcessed: async (id) => { processed.add(id); },
      releaseEvent: async (id) => { claimed.delete(id); },
    },
  });

  const makeReq = (id: string) => {
    const payload = JSON.stringify({ id, type: "customer.subscription.updated", data: { object: subscription } });
    return new Request("https://example.test/api/stripe/webhook", {
      method: "POST",
      body: payload,
      headers: { "stripe-signature": sdk.webhooks.generateTestHeaderString({ payload, secret: "whsec_local_only" }) },
    });
  };

  // 1. Two concurrent identical deliveries of evt_concurrent_1 -> serialized into 1 Stripe retrieve
  const depsFailOnce = makeDeps(true);
  const p1 = handleStripeWebhook(makeReq("evt_concurrent_1"), depsFailOnce);
  const p2 = handleStripeWebhook(makeReq("evt_concurrent_1"), depsFailOnce);
  releaseRetrieve();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.status, 500, "first attempt fails on partial Supabase error -> 500 so Stripe retries");
  assert.equal(r2.status, 500);
  assert.equal(retrieveCalls, 1, "concurrent identical deliveries must serialize in-flight");
  assert.equal(claimed.has("evt_concurrent_1"), false, "failed attempt must release claim for Stripe retry");

  // 2. Stripe retries evt_concurrent_1 -> succeeds with 200 and marks durably processed
  const retryRes = await handleStripeWebhook(makeReq("evt_concurrent_1"), depsFailOnce);
  assert.equal(retryRes.status, 200);
  assert.equal(processed.has("evt_concurrent_1"), true);

  // 3. Subsequent duplicate delivery of evt_concurrent_1 -> acknowledged as duplicate without calling Stripe again
  const dupRes = await handleStripeWebhook(makeReq("evt_concurrent_1"), depsFailOnce);
  assert.equal(dupRes.status, 200);
  assert.equal(retrieveCalls, 2, "durable duplicate event must not re-call Stripe");
});

test("persistenceStore: deduplication, in_progress 503, stale claim fencing, ownership conflict, and failure release", async () => {
  const { default: Stripe } = await import("stripe");
  const { handleStripeWebhook } = await import("./webhook");
  const sdk = new Stripe("sk_test_x");

  const subscription = {
    id: "sub_persist_1",
    customer: "cus_persist_1",
    status: "active",
    metadata: { supabase_user_id: "00000000-0000-4000-8000-000000000101" },
    cancel_at_period_end: false,
    items: { data: [{ current_period_end: 1800000000, price: { id: "price_starter" } }] },
  };

  const makeReq = (id: string, type = "customer.subscription.updated") => {
    const payload = JSON.stringify({ id, type, data: { object: subscription } });
    return new Request("https://example.test/api/stripe/webhook", {
      method: "POST",
      body: payload,
      headers: { "stripe-signature": sdk.webhooks.generateTestHeaderString({ payload, secret: "whsec_local_only" }) },
    });
  };

  const fakeService = {
    from(table: string) {
      if (table === "marketing_events") return { async upsert() { return { error: null }; } };
      const chain = {
        select() { return chain; },
        eq() { return chain; },
        async maybeSingle() { return { data: null, error: null }; },
      };
      return chain;
    },
  };

  // 1. Duplicate event -> 200 without calling Stripe
  let stripeRetrieveCalls = 0;
  const dupRes = await handleStripeWebhook(makeReq("evt_p_dup"), {
    stripe: () => ({
      webhooks: sdk.webhooks,
      subscriptions: { retrieve: async () => { stripeRetrieveCalls++; return subscription as never; } },
    }) as never,
    service: () => fakeService as never,
    webhookSecret: () => "whsec_local_only",
    persistenceStore: () => ({
      claimEvent: async () => ({ outcome: "duplicate", status: "processed", attemptCount: 1 }),
      applySubscription: async () => { throw new Error("must not apply"); },
      completeEvent: async () => { throw new Error("must not complete"); },
    }),
  });
  assert.equal(dupRes.status, 200);
  assert.equal(stripeRetrieveCalls, 0);

  // 2. Concurrent in_progress event -> 503 without calling Stripe
  const inProgRes = await handleStripeWebhook(makeReq("evt_p_busy"), {
    stripe: () => ({
      webhooks: sdk.webhooks,
      subscriptions: { retrieve: async () => { stripeRetrieveCalls++; return subscription as never; } },
    }) as never,
    service: () => fakeService as never,
    webhookSecret: () => "whsec_local_only",
    persistenceStore: () => ({
      claimEvent: async () => ({ outcome: "in_progress", attemptCount: 1 }),
      applySubscription: async () => { throw new Error("must not apply"); },
      completeEvent: async () => { throw new Error("must not complete"); },
    }),
  });
  assert.equal(inProgRes.status, 503);
  assert.equal(stripeRetrieveCalls, 0);

  // 3. Stale claim_token rejected at applySubscription -> 503
  const staleRes = await handleStripeWebhook(makeReq("evt_p_stale"), {
    stripe: () => ({
      webhooks: sdk.webhooks,
      subscriptions: { retrieve: async () => subscription as never },
    }) as never,
    service: () => fakeService as never,
    webhookSecret: () => "whsec_local_only",
    persistenceStore: () => ({
      claimEvent: async () => ({ outcome: "claimed", claimToken: "tok-1", attemptCount: 1 }),
      applySubscription: async () => ({ applied: false, reason: "stale_claim_token" }),
      completeEvent: async () => ({ ok: true }),
    }),
  });
  assert.equal(staleRes.status, 503);

  // 4. Cross-account ownership_conflict at applySubscription -> 200 ignored
  const conflictRes = await handleStripeWebhook(makeReq("evt_p_conflict"), {
    stripe: () => ({
      webhooks: sdk.webhooks,
      subscriptions: { retrieve: async () => subscription as never },
    }) as never,
    service: () => fakeService as never,
    webhookSecret: () => "whsec_local_only",
    persistenceStore: () => ({
      claimEvent: async () => ({ outcome: "claimed", claimToken: "tok-2", attemptCount: 1 }),
      applySubscription: async () => ({ applied: false, reason: "ownership_conflict" }),
      completeEvent: async () => ({ ok: true }),
    }),
  });
  assert.equal(conflictRes.status, 200);
  assert.deepEqual(await conflictRes.json(), { received: true, ignored: "ownership_mismatch" });

  // 5. Interruption before DB commit (Stripe retrieve fails) -> releases claim with token + returns 500
  const completeCalls: Array<{ action: string; claimToken: string }> = [];
  const stripeFailRes = await handleStripeWebhook(makeReq("evt_p_fail_stripe"), {
    stripe: () => ({
      webhooks: sdk.webhooks,
      subscriptions: { retrieve: async () => { throw new Error("stripe_timeout"); } },
    }) as never,
    service: () => fakeService as never,
    webhookSecret: () => "whsec_local_only",
    persistenceStore: () => ({
      claimEvent: async () => ({ outcome: "reclaimed", claimToken: "tok-reclaim", attemptCount: 2 }),
      applySubscription: async () => { throw new Error("must not apply"); },
      completeEvent: async (input) => {
        completeCalls.push({ action: input.action, claimToken: input.claimToken });
        return { ok: true };
      },
    }),
  });
  assert.equal(stripeFailRes.status, 500);
  assert.deepEqual(completeCalls, [{ action: "release", claimToken: "tok-reclaim" }]);
});




