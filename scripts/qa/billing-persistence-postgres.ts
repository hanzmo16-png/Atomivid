/**
 * Real local PostgreSQL 16 multi-connection verification for Atomivid billing financial persistence.
 *
 * Uses independent pg.Client connections simulating separate serverless instances,
 * exercising Atomivid's real buildCheckoutUrl(), handleStripeWebhook(), and SQL RPCs
 * under service_role / anon / authenticated roles. Zero external network calls, USD 0.
 */
import assert from "node:assert/strict";
import { Client, Pool } from "pg";
import Stripe from "stripe";
import { buildCheckoutUrl, type OpenCheckoutSessionSummary } from "@/lib/billing/checkout";
import { ConcurrentCheckoutError, ExistingSubscriptionError } from "@/lib/billing/checkout-error";
import {
  parseCheckoutBeginResult,
  parseFencedMutationResult,
  parseWebhookApplyResult,
  parseWebhookClaimResult,
  type CheckoutPersistenceStore,
  type WebhookPersistenceStore,
} from "@/lib/billing/persistence";
import { handleStripeWebhook } from "@/lib/billing/webhook";

const PG_CONFIG = {
  host: process.env.PGHOST ?? "/tmp",
  port: Number(process.env.PGPORT ?? "55644"),
  user: process.env.PGUSER ?? "postgres",
  database: process.env.PGDATABASE ?? "postgres",
};

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const USER_C = "33333333-3333-4333-8333-333333333333";
const USER_D = "44444444-4444-4444-8444-444444444444";
const USER_E = "55555555-5555-4555-8555-555555555555";
const USER_F = "66666666-6666-4666-8666-666666666666";

const PRICE_STARTER = "price_pg_starter_19";
const PRICE_PRO = "price_pg_pro_49";
const PRICE_BUSINESS = "price_pg_business_129";
const SITE_URL = "https://atomivid.local.test";
const WEBHOOK_SECRET = "whsec_pg_local_test";

const BILLING_RPCS = [
  "public.billing_checkout_begin(uuid, text, text, integer)",
  "public.billing_checkout_extend_lease(uuid, uuid, uuid, bigint, integer, text)",
  "public.billing_checkout_record_session(uuid, uuid, uuid, bigint, text, text, text)",
  "public.billing_checkout_transition(uuid, uuid, uuid, bigint, text, text, text)",
  "public.billing_webhook_claim_event(text, text, integer)",
  "public.billing_webhook_apply_subscription(text, uuid, uuid, text, text, text, text, timestamptz, boolean)",
  "public.billing_webhook_complete_event(text, uuid, text, text)",
] as const;

async function connectAsRole(role: "service_role" | "anon" | "authenticated", jwtSub?: string): Promise<Client> {
  const client = new Client({ ...PG_CONFIG, user: "authenticator" });
  await client.connect();
  await client.query(`set role ${role}`);
  if (jwtSub) {
    await client.query(`select set_config('request.jwt.claim.sub', $1, false)`, [jwtSub]);
    await client.query(`select set_config('request.jwt.claims', $1, false)`, [
      JSON.stringify({ sub: jwtSub, role }),
    ]);
  }
  return client;
}

/**
 * Wraps a dedicated PostgreSQL connection (simulating one serverless instance running as service_role)
 * into Atomivid's CheckoutPersistenceStore interface calling the real SQL RPCs.
 */
function makePgCheckoutStore(client: Client): CheckoutPersistenceStore {
  return {
    async beginAttempt({ userId, planId, priceId, leaseSeconds = 30 }) {
      const { rows } = await client.query(
        `select public.billing_checkout_begin($1::uuid, $2::text, $3::text, $4::integer) as res`,
        [userId, planId, priceId, leaseSeconds],
      );
      return parseCheckoutBeginResult(rows[0].res);
    },
    async extendLease({ attemptId, userId, lockToken, fenceVersion, leaseSeconds = 30, stripeCustomerId = null }) {
      const { rows } = await client.query(
        `select public.billing_checkout_extend_lease($1::uuid, $2::uuid, $3::uuid, $4::bigint, $5::integer, $6::text) as res`,
        [attemptId, userId, lockToken, fenceVersion, leaseSeconds, stripeCustomerId],
      );
      return parseFencedMutationResult(rows[0].res);
    },
    async recordSession({ attemptId, userId, lockToken, fenceVersion, stripeCustomerId, stripeSessionId, checkoutUrl }) {
      const { rows } = await client.query(
        `select public.billing_checkout_record_session($1::uuid, $2::uuid, $3::uuid, $4::bigint, $5::text, $6::text, $7::text) as res`,
        [attemptId, userId, lockToken, fenceVersion, stripeCustomerId, stripeSessionId, checkoutUrl],
      );
      return parseFencedMutationResult(rows[0].res);
    },
    async transitionAttempt({ attemptId, userId, lockToken, fenceVersion, nextStatus, errorCode = null, stripeCustomerId = null }) {
      const { rows } = await client.query(
        `select public.billing_checkout_transition($1::uuid, $2::uuid, $3::uuid, $4::bigint, $5::text, $6::text, $7::text) as res`,
        [attemptId, userId, lockToken, fenceVersion, nextStatus, errorCode, stripeCustomerId],
      );
      return parseFencedMutationResult(rows[0].res);
    },
  };
}

function makePgWebhookStore(client: Client): WebhookPersistenceStore {
  return {
    async claimEvent({ eventId, eventType, leaseSeconds = 60 }) {
      const { rows } = await client.query(
        `select public.billing_webhook_claim_event($1::text, $2::text, $3::integer) as res`,
        [eventId, eventType, leaseSeconds],
      );
      return parseWebhookClaimResult(rows[0].res);
    },
    async applySubscription(input) {
      const { rows } = await client.query(
        `select public.billing_webhook_apply_subscription(
           $1::text, $2::uuid, $3::uuid, $4::text, $5::text, $6::text, $7::text, $8::timestamptz, $9::boolean
         ) as res`,
        [
          input.eventId,
          input.claimToken,
          input.userId,
          input.stripeCustomerId,
          input.stripeSubscriptionId,
          input.status,
          input.priceId,
          input.currentPeriodEnd,
          input.cancelAtPeriodEnd,
        ],
      );
      return parseWebhookApplyResult(rows[0].res);
    },
    async completeEvent({ eventId, claimToken, action, errorCode = null }) {
      const { rows } = await client.query(
        `select public.billing_webhook_complete_event($1::text, $2::uuid, $3::text, $4::text) as res`,
        [eventId, claimToken, action, errorCode],
      );
      return parseFencedMutationResult(rows[0].res);
    },
  };
}

/** Minimal Supabase-like facade over a real pg.Client (service_role) for handleStripeWebhook. */
function makePgServiceFacade(client: Client) {
  return {
    from(table: string) {
      if (table === "marketing_events") {
        return { async upsert() { return { error: null }; } };
      }
      if (table === "subscriptions") {
        return {
          select() {
            return {
              eq(col: string, val: string) {
                return {
                  async maybeSingle() {
                    if (col !== "stripe_customer_id" && col !== "user_id") {
                      return { data: null, error: { code: "INVALID_COL" } };
                    }
                    const { rows } = await client.query(
                      `select user_id, status, stripe_customer_id, stripe_subscription_id from public.subscriptions where ${col} = $1 limit 1`,
                      [val],
                    );
                    return { data: rows[0] ?? null, error: null };
                  },
                };
              },
            };
          },
        };
      }
      throw new Error(`Unexpected table: ${table}`);
    },
  };
}

async function assertSqlPermissionDenied(fn: () => Promise<unknown>, label: string): Promise<void> {
  try {
    await fn();
    assert.fail(`Expected permission denied (42501) for ${label}`);
  } catch (err) {
    const code = (err as { code?: string })?.code;
    assert.equal(code, "42501", `${label}: expected SQLSTATE 42501, got ${String(code)} (${String(err)})`);
  }
}

async function main() {
  const adminPool = new Pool(PG_CONFIG);
  const openClients: Client[] = [];
  const track = <T extends Client>(c: T): T => { openClients.push(c); return c; };

  try {
    // Seed auth.users (canonical UUID accounts)
    for (const [id, email] of [
      [USER_A, "a@atomivid.test"],
      [USER_B, "b@atomivid.test"],
      [USER_C, "c@atomivid.test"],
      [USER_D, "d@atomivid.test"],
      [USER_E, "e@atomivid.test"],
      [USER_F, "f@atomivid.test"],
    ]) {
      await adminPool.query(`insert into auth.users (id, email) values ($1, $2)`, [id, email]);
    }

    // =========================================================================
    // TEST 1: PostgreSQL Security — SECURITY DEFINER, search_path='', REVOKE/GRANT, RLS
    // =========================================================================
    const { rows: fnMeta } = await adminPool.query(`
      select p.proname, p.prosecdef, p.proconfig
        from pg_proc p
        join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public'
         and p.proname like 'billing_%'
       order by p.proname
    `);
    assert.equal(fnMeta.length, 7, "expected exactly 7 billing_* RPC functions");
    for (const fn of fnMeta) {
      assert.equal(fn.prosecdef, true, `${fn.proname} must be SECURITY DEFINER`);
      assert.ok(
        Array.isArray(fn.proconfig) &&
          (fn.proconfig.includes('search_path=""') || fn.proconfig.includes("search_path=")),
        `${fn.proname} must set search_path='' (got ${JSON.stringify(fn.proconfig)})`,
      );
    }

    for (const tbl of ["public.billing_checkout_attempts", "public.stripe_webhook_events"]) {
      const { rows } = await adminPool.query(
        `select
           has_table_privilege('public', $1, 'SELECT') as pub_s,
           has_table_privilege('anon', $1, 'SELECT') as anon_s,
           has_table_privilege('anon', $1, 'INSERT') as anon_i,
           has_table_privilege('authenticated', $1, 'SELECT') as auth_s,
           has_table_privilege('authenticated', $1, 'INSERT') as auth_i,
           has_table_privilege('authenticated', $1, 'UPDATE') as auth_u,
           has_table_privilege('authenticated', $1, 'DELETE') as auth_d,
           has_table_privilege('service_role', $1, 'SELECT') as svc_s
        `,
        [tbl],
      );
      const r = rows[0];
      assert.equal(r.pub_s, false, `PUBLIC must not SELECT ${tbl}`);
      assert.equal(r.anon_s, false, `anon must not SELECT ${tbl}`);
      assert.equal(r.anon_i, false, `anon must not INSERT ${tbl}`);
      assert.equal(r.auth_s, false, `authenticated must not SELECT ${tbl}`);
      assert.equal(r.auth_i, false, `authenticated must not INSERT ${tbl}`);
      assert.equal(r.auth_u, false, `authenticated must not UPDATE ${tbl}`);
      assert.equal(r.auth_d, false, `authenticated must not DELETE ${tbl}`);
      assert.equal(r.svc_s, true, `service_role must SELECT ${tbl}`);
    }

    for (const sig of BILLING_RPCS) {
      const { rows } = await adminPool.query(
        `select
           has_function_privilege('public', $1, 'EXECUTE') as pub_x,
           has_function_privilege('anon', $1, 'EXECUTE') as anon_x,
           has_function_privilege('authenticated', $1, 'EXECUTE') as auth_x,
           has_function_privilege('service_role', $1, 'EXECUTE') as svc_x
        `,
        [sig],
      );
      const r = rows[0];
      assert.equal(r.pub_x, false, `PUBLIC must not EXECUTE ${sig}`);
      assert.equal(r.anon_x, false, `anon must not EXECUTE ${sig}`);
      assert.equal(r.auth_x, false, `authenticated must not EXECUTE ${sig}`);
      assert.equal(r.svc_x, true, `service_role must EXECUTE ${sig}`);
    }

    // Live execution attempts as anon & authenticated MUST fail with SQLSTATE 42501
    const anonClient = track(await connectAsRole("anon"));
    const authUserA = track(await connectAsRole("authenticated", USER_A));

    await assertSqlPermissionDenied(
      () => anonClient.query(`select * from public.billing_checkout_attempts`),
      "anon SELECT billing_checkout_attempts",
    );
    await assertSqlPermissionDenied(
      () => anonClient.query(`select * from public.stripe_webhook_events`),
      "anon SELECT stripe_webhook_events",
    );
    await assertSqlPermissionDenied(
      () => anonClient.query(`select public.billing_checkout_begin($1::uuid, 'starter', $2, 30)`, [USER_A, PRICE_STARTER]),
      "anon EXECUTE billing_checkout_begin",
    );
    await assertSqlPermissionDenied(
      () => authUserA.query(`select * from public.billing_checkout_attempts`),
      "authenticated SELECT billing_checkout_attempts",
    );
    await assertSqlPermissionDenied(
      () => authUserA.query(`select public.billing_checkout_begin($1::uuid, 'starter', $2, 30)`, [USER_A, PRICE_STARTER]),
      "authenticated EXECUTE billing_checkout_begin",
    );
    await assertSqlPermissionDenied(
      () => authUserA.query(`select public.billing_webhook_claim_event('evt_x', 'customer.subscription.updated', 60)`),
      "authenticated EXECUTE billing_webhook_claim_event",
    );

    // RLS isolation on public.subscriptions: User A sees ONLY User A's row, never User B's, and cannot mutate
    await adminPool.query(
      `insert into public.subscriptions (user_id, stripe_customer_id, stripe_subscription_id, status, price_id)
       values ($1, 'cus_rls_a', 'sub_rls_a', 'canceled', $3),
              ($2, 'cus_rls_b', 'sub_rls_b', 'canceled', $3)`,
      [USER_A, USER_B, PRICE_STARTER],
    );
    const { rows: visibleToA } = await authUserA.query(`select user_id from public.subscriptions`);
    assert.deepEqual(visibleToA.map((r) => r.user_id), [USER_A], "RLS must isolate User A from User B");
    const updRes = await authUserA.query(`update public.subscriptions set status = 'active' where user_id = $1`, [USER_A]);
    assert.equal(updRes.rowCount, 0, "authenticated UPDATE must affect 0 rows under RLS");
    const delRes = await authUserA.query(`delete from public.subscriptions where user_id = $1`, [USER_A]);
    assert.equal(delRes.rowCount, 0, "authenticated DELETE must affect 0 rows under RLS");
    const { rows: stillCanceled } = await adminPool.query(`select status from public.subscriptions where user_id = $1`, [USER_A]);
    assert.equal(stillCanceled[0].status, "canceled", "subscription row must remain unmodified");
    await assertSqlPermissionDenied(
      () => authUserA.query(`insert into public.subscriptions (user_id, status) values ($1, 'active')`, [USER_C]),
      "authenticated INSERT subscription (blocked by RLS)",
    );
    console.log("PASS [1/7]: Security (SECURITY DEFINER, search_path='', REVOKE PUBLIC/anon/authenticated, service_role only, RLS isolation)");

    // =========================================================================
    // TEST 2: Cross-account token/lock manipulation blocked + invalid args rejected
    // =========================================================================
    const svc1 = track(await connectAsRole("service_role"));
    const store1 = makePgCheckoutStore(svc1);

    const leaseA = await store1.beginAttempt({ userId: USER_A, planId: "starter", priceId: PRICE_STARTER, leaseSeconds: 30 });
    assert.equal(leaseA.action, "acquired");

    const crossExtend = await store1.extendLease({
      attemptId: leaseA.attemptId,
      userId: USER_B, // wrong account UUID!
      lockToken: leaseA.lockToken,
      fenceVersion: leaseA.fenceVersion,
      leaseSeconds: 30,
    });
    assert.deepEqual(crossExtend, { ok: false, reason: "stale_lock_owner", safeToExpire: undefined });

    const crossRecord = await store1.recordSession({
      attemptId: leaseA.attemptId,
      userId: USER_B,
      lockToken: leaseA.lockToken,
      fenceVersion: leaseA.fenceVersion,
      stripeCustomerId: "cus_hijack",
      stripeSessionId: "cs_hijack",
      checkoutUrl: "https://checkout.stripe.test/hijack",
    });
    assert.equal(crossRecord.ok, false);
    assert.equal(crossRecord.reason, "stale_lock_owner");

    const crossTransition = await store1.transitionAttempt({
      attemptId: leaseA.attemptId,
      userId: USER_B,
      lockToken: leaseA.lockToken,
      fenceVersion: leaseA.fenceVersion,
      nextStatus: "failed",
    });
    assert.equal(crossTransition.ok, false);

    // Invalid args raise exception
    await assert.rejects(
      () => svc1.query(`select public.billing_checkout_begin($1::uuid, 'invalid_plan', $2, 30)`, [USER_A, PRICE_STARTER]),
      /BILLING_CHECKOUT_INVALID_ARGS/,
    );
    await assert.rejects(
      () => svc1.query(`select public.billing_checkout_begin($1::uuid, 'starter', $2, 1)`, [USER_A, PRICE_STARTER]),
      /BILLING_CHECKOUT_INVALID_ARGS/,
    );

    // Cleanly expire User A's attempt for next test
    const cleanExp = await store1.transitionAttempt({
      attemptId: leaseA.attemptId,
      userId: USER_A,
      lockToken: leaseA.lockToken,
      fenceVersion: leaseA.fenceVersion,
      nextStatus: "expired",
    });
    assert.equal(cleanExp.ok, true);
    console.log("PASS [2/7]: Cross-account UUID/token manipulation blocked & argument validation enforced");

    // =========================================================================
    // TEST 3: Multi-connection distributed concurrency (5 independent PG connections)
    // =========================================================================
    const concClients = await Promise.all(Array.from({ length: 5 }, () => connectAsRole("service_role").then(track)));

    // 3A: 5 simultaneous requests for User A, SAME plan (Starter)
    let releaseStripeA!: () => void;
    const stripeBarrierA = new Promise<void>((r) => { releaseStripeA = r; });
    let stripeCreatesA = 0;
    let firstEnteredA!: () => void;
    const enteredPromiseA = new Promise<void>((r) => { firstEnteredA = r; });

    const promisesA = concClients.map((client, idx) =>
      buildCheckoutUrl(
        { id: USER_A, email: "a@atomivid.test" },
        {
          planId: "starter",
          priceId: PRICE_STARTER,
          siteUrl: SITE_URL,
          checkoutStore: makePgCheckoutStore(client),
          getExistingCustomerId: async () => "cus_rls_a",
          retrieveCustomer: async () => ({ id: "cus_rls_a", deleted: false, metadata: { supabase_user_id: USER_A } }),
          listCustomerSubscriptions: async () => [],
          listOpenCheckoutSessions: async () => [],
          createCheckoutSession: async (_params, opts) => {
            stripeCreatesA++;
            firstEnteredA();
            await stripeBarrierA;
            return {
              id: `cs_conc_a_${idx}`,
              url: `https://checkout.stripe.test/conc_a_${idx}?ik=${opts?.idempotencyKey}`,
            } as never;
          },
        },
      ),
    );

    const settledA = Promise.allSettled(promisesA);
    await enteredPromiseA;
    // Give the other 4 independent connections time to hit PostgreSQL while #1 is in-flight
    await new Promise((r) => setTimeout(r, 80));
    releaseStripeA();
    const resultsA = await settledA;
    const fulfilledA = resultsA.filter((r) => r.status === "fulfilled");
    const busyA = resultsA.filter((r) => r.status === "rejected" && r.reason instanceof ConcurrentCheckoutError);
    assert.equal(stripeCreatesA, 1, "exactly 1 Stripe checkout session must be created across 5 concurrent instances (same plan)");
    assert.equal(fulfilledA.length, 1);
    assert.equal(busyA.length, 4);

    // 3B: 5 simultaneous requests for User B, DIFFERENT plans (Starter, Pro, Business, Pro, Starter)
    let releaseStripeB!: () => void;
    const stripeBarrierB = new Promise<void>((r) => { releaseStripeB = r; });
    let stripeCreatesB = 0;
    let firstEnteredB!: () => void;
    const enteredPromiseB = new Promise<void>((r) => { firstEnteredB = r; });
    const planMix = [
      { planId: "starter" as const, priceId: PRICE_STARTER },
      { planId: "pro" as const, priceId: PRICE_PRO },
      { planId: "business" as const, priceId: PRICE_BUSINESS },
      { planId: "pro" as const, priceId: PRICE_PRO },
      { planId: "starter" as const, priceId: PRICE_STARTER },
    ];

    const promisesB = concClients.map((client, idx) =>
      buildCheckoutUrl(
        { id: USER_B, email: "b@atomivid.test" },
        {
          planId: planMix[idx].planId,
          priceId: planMix[idx].priceId,
          siteUrl: SITE_URL,
          checkoutStore: makePgCheckoutStore(client),
          getExistingCustomerId: async () => "cus_rls_b",
          retrieveCustomer: async () => ({ id: "cus_rls_b", deleted: false, metadata: { supabase_user_id: USER_B } }),
          listCustomerSubscriptions: async () => [],
          listOpenCheckoutSessions: async () => [],
          createCheckoutSession: async () => {
            stripeCreatesB++;
            firstEnteredB();
            await stripeBarrierB;
            return { id: `cs_conc_b_${idx}`, url: `https://checkout.stripe.test/conc_b_${idx}` } as never;
          },
        },
      ),
    );
    const settledB = Promise.allSettled(promisesB);
    await enteredPromiseB;
    await new Promise((r) => setTimeout(r, 80));
    releaseStripeB();
    const resultsB = await settledB;
    assert.equal(stripeCreatesB, 1, "exactly 1 Stripe session across 5 concurrent instances (mixed plans)");
    assert.equal(resultsB.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal(resultsB.filter((r) => r.status === "rejected" && r.reason instanceof ConcurrentCheckoutError).length, 4);

    const { rows: openCountRows } = await adminPool.query(
      `select user_id, count(*)::int as cnt
         from public.billing_checkout_attempts
        where status in ('acquiring', 'session_created', 'uncertain')
        group by user_id`,
    );
    for (const row of openCountRows) {
      assert.equal(row.cnt, 1, `user ${row.user_id} must have at most 1 open attempt`);
    }
    console.log("PASS [3/7]: Multi-connection distributed concurrency (5 independent connections, same plan & mixed plans -> 1 Stripe call each)");

    // =========================================================================
    // TEST 4: Stable operation-lifetime idempotency & recovery across >2 min timeout
    // =========================================================================
    const svc2 = track(await connectAsRole("service_role"));
    const stripeIdempotencyCache = new Map<string, { id: string; url: string }>();
    const seenKeysC: string[] = [];
    let realSessionsCreatedC = 0;

    // Attempt 1: Stripe accepts under K, creates cs_timeout_c, then connection drops before response reaches Node!
    await assert.rejects(
      () => buildCheckoutUrl(
        { id: USER_C, email: "c@atomivid.test" },
        {
          planId: "starter",
          priceId: PRICE_STARTER,
          siteUrl: SITE_URL,
          checkoutStore: makePgCheckoutStore(svc1),
          getExistingCustomerId: async () => "cus_c",
          retrieveCustomer: async () => ({ id: "cus_c", deleted: false, metadata: { supabase_user_id: USER_C } }),
          listCustomerSubscriptions: async () => [],
          listOpenCheckoutSessions: async () => [],
          createCheckoutSession: async (_params, opts) => {
            const key = String(opts?.idempotencyKey);
            seenKeysC.push(key);
            realSessionsCreatedC++;
            stripeIdempotencyCache.set(key, { id: "cs_timeout_c", url: "https://checkout.stripe.test/timeout_c" });
            throw new Stripe.errors.StripeConnectionError({ message: "socket hang up after Stripe accepted", type: "api_error" });
          },
        },
      ),
    );

    const { rows: afterTimeoutC } = await adminPool.query(
      `select id, status, idempotency_key, fence_version from public.billing_checkout_attempts where user_id = $1`,
      [USER_C],
    );
    assert.equal(afterTimeoutC.length, 1);
    assert.equal(afterTimeoutC[0].status, "uncertain");
    assert.equal(Number(afterTimeoutC[0].fence_version), 1);

    // Advance past 2-minute window (backdate 6 minutes) -> retry on SECOND independent connection
    await adminPool.query(
      `update public.billing_checkout_attempts
          set created_at = created_at - interval '6 minutes',
              updated_at = updated_at - interval '6 minutes'
        where id = $1`,
      [afterTimeoutC[0].id],
    );

    const recoveredUrlC = await buildCheckoutUrl(
      { id: USER_C, email: "c@atomivid.test" },
      {
        planId: "starter",
        priceId: PRICE_STARTER,
        siteUrl: SITE_URL,
        checkoutStore: makePgCheckoutStore(svc2),
        getExistingCustomerId: async () => "cus_c",
        retrieveCustomer: async () => ({ id: "cus_c", deleted: false, metadata: { supabase_user_id: USER_C } }),
        listCustomerSubscriptions: async () => [],
        listOpenCheckoutSessions: async () => [], // Even if list hasn't indexed yet, idempotencyKey replays!
        createCheckoutSession: async (_params, opts) => {
          const key = String(opts?.idempotencyKey);
          seenKeysC.push(key);
          const cached = stripeIdempotencyCache.get(key);
          if (cached) return cached as never;
          realSessionsCreatedC++;
          return { id: "cs_duplicate_bug", url: "https://checkout.stripe.test/dup_bug" } as never;
        },
      },
    );
    assert.equal(recoveredUrlC, "https://checkout.stripe.test/timeout_c");
    assert.equal(seenKeysC.length, 2);
    assert.equal(seenKeysC[0], seenKeysC[1], "operation-lifetime idempotency_key MUST stay identical even 6 minutes later");
    assert.equal(realSessionsCreatedC, 1, "must recover cs_timeout_c without creating a second Stripe session");

    const { rows: afterRecoverC } = await adminPool.query(
      `select status, fence_version, stripe_session_id from public.billing_checkout_attempts where user_id = $1`,
      [USER_C],
    );
    assert.equal(afterRecoverC[0].status, "session_created");
    assert.equal(Number(afterRecoverC[0].fence_version), 2);
    assert.equal(afterRecoverC[0].stripe_session_id, "cs_timeout_c");
    console.log("PASS [4/7]: Stable operation-lifetime idempotency & timeout recovery across >2 min window");

    // =========================================================================
    // TEST 5: Lease expiration while executing + Stale owner fencing (5A safeToExpire=false, 5B safeToExpire=true)
    // =========================================================================
    // 5A: Instance 1 acquires Starter, sleeps while lease expires; Instance 2 reclaims and recovers cs_shared_e.
    //     Instance 1 wakes up with cs_shared_e -> recordSession rejected with safe_to_expire=false -> cs_shared_e NOT expired!
    let releaseSlow5A!: () => void;
    const slowBarrier5A = new Promise<void>((r) => { releaseSlow5A = r; });
    let enteredSlow5A!: () => void;
    const entered5A = new Promise<void>((r) => { enteredSlow5A = r; });
    const expired5A: string[] = [];

    const pSlow5A = buildCheckoutUrl(
      { id: USER_E, email: "e@atomivid.test" },
      {
        planId: "starter",
        priceId: PRICE_STARTER,
        siteUrl: SITE_URL,
        checkoutStore: makePgCheckoutStore(svc1),
        getExistingCustomerId: async () => "cus_e",
        retrieveCustomer: async () => ({ id: "cus_e", deleted: false, metadata: { supabase_user_id: USER_E } }),
        listCustomerSubscriptions: async () => [],
        listOpenCheckoutSessions: async () => [],
        expireCheckoutSession: async (id) => { expired5A.push(id); },
        createCheckoutSession: async () => {
          enteredSlow5A();
          await slowBarrier5A;
          return { id: "cs_shared_e", url: "https://checkout.stripe.test/shared_e" } as never;
        },
      },
    );
    await entered5A;
    // Expire Instance 1's lease while it is stalled in Stripe
    await adminPool.query(
      `update public.billing_checkout_attempts set lease_expires_at = now() - interval '5 seconds' where user_id = $1`,
      [USER_E],
    );
    // Instance 2 reclaims and records cs_shared_e via Stripe reconciliation
    const urlByInst2 = await buildCheckoutUrl(
      { id: USER_E, email: "e@atomivid.test" },
      {
        planId: "starter",
        priceId: PRICE_STARTER,
        siteUrl: SITE_URL,
        checkoutStore: makePgCheckoutStore(svc2),
        getExistingCustomerId: async () => "cus_e",
        retrieveCustomer: async () => ({ id: "cus_e", deleted: false, metadata: { supabase_user_id: USER_E } }),
        listCustomerSubscriptions: async () => [],
        listOpenCheckoutSessions: async () => [{
          id: "cs_shared_e", status: "open", mode: "subscription",
          url: "https://checkout.stripe.test/shared_e", client_reference_id: USER_E, priceId: PRICE_STARTER, created: 100,
        }],
        createCheckoutSession: async () => { throw new Error("should have reused cs_shared_e"); },
      },
    );
    assert.equal(urlByInst2, "https://checkout.stripe.test/shared_e");
    // Now Instance 1 wakes up from Stripe with cs_shared_e
    releaseSlow5A();
    await assert.rejects(() => pSlow5A, ConcurrentCheckoutError);
    assert.deepEqual(expired5A, [], "stale owner MUST NOT expire cs_shared_e recovered by Instance 2");

    // 5B: Instance 1 acquires Starter for User F, stalls in Stripe; lease expires; Instance 2 switches to Pro & records cs_pro_f.
    //     Instance 1 wakes up with orphaned cs_starter_orphan_f -> safe_to_expire=true -> orphan IS expired!
    let releaseSlow5B!: () => void;
    const slowBarrier5B = new Promise<void>((r) => { releaseSlow5B = r; });
    let enteredSlow5B!: () => void;
    const entered5B = new Promise<void>((r) => { enteredSlow5B = r; });
    const expired5B: string[] = [];

    const pSlow5B = buildCheckoutUrl(
      { id: USER_F, email: "f@atomivid.test" },
      {
        planId: "starter",
        priceId: PRICE_STARTER,
        siteUrl: SITE_URL,
        checkoutStore: makePgCheckoutStore(svc1),
        getExistingCustomerId: async () => "cus_f",
        retrieveCustomer: async () => ({ id: "cus_f", deleted: false, metadata: { supabase_user_id: USER_F } }),
        listCustomerSubscriptions: async () => [],
        listOpenCheckoutSessions: async () => [],
        expireCheckoutSession: async (id) => { expired5B.push(id); },
        createCheckoutSession: async () => {
          enteredSlow5B();
          await slowBarrier5B;
          return { id: "cs_starter_orphan_f", url: "https://checkout.stripe.test/orphan_f" } as never;
        },
      },
    );
    await entered5B;
    await adminPool.query(
      `update public.billing_checkout_attempts set lease_expires_at = now() - interval '5 seconds' where user_id = $1`,
      [USER_F],
    );
    const urlPro5B = await buildCheckoutUrl(
      { id: USER_F, email: "f@atomivid.test" },
      {
        planId: "pro",
        priceId: PRICE_PRO,
        siteUrl: SITE_URL,
        checkoutStore: makePgCheckoutStore(svc2),
        getExistingCustomerId: async () => "cus_f",
        retrieveCustomer: async () => ({ id: "cus_f", deleted: false, metadata: { supabase_user_id: USER_F } }),
        listCustomerSubscriptions: async () => [],
        listOpenCheckoutSessions: async () => [],
        expireCheckoutSession: async (id) => { expired5B.push(id); },
        createCheckoutSession: async () => ({ id: "cs_pro_f", url: "https://checkout.stripe.test/pro_f" } as never),
      },
    );
    assert.equal(urlPro5B, "https://checkout.stripe.test/pro_f");
    releaseSlow5B();
    await assert.rejects(() => pSlow5B, ConcurrentCheckoutError);
    assert.deepEqual(expired5B, ["cs_starter_orphan_f"], "abandoned orphan session from stale worker must be expired");
    console.log("PASS [5/7]: Lease expiration & fencing (safeToExpire=false preserves recovered session; safeToExpire=true expires orphan)");

    // =========================================================================
    // TEST 6: Session reuse (same plan) & plan switch (expire old -> create new)
    // =========================================================================
    // User F currently has open Pro session cs_pro_f
    const reusedF = await buildCheckoutUrl(
      { id: USER_F, email: "f@atomivid.test" },
      {
        planId: "pro",
        priceId: PRICE_PRO,
        siteUrl: SITE_URL,
        checkoutStore: makePgCheckoutStore(svc1),
        getExistingCustomerId: async () => "cus_f",
        retrieveCheckoutSession: async (id): Promise<OpenCheckoutSessionSummary> => ({
          id, status: "open", mode: "subscription", url: "https://checkout.stripe.test/pro_f",
          client_reference_id: USER_F, priceId: PRICE_PRO, created: 200,
        }),
        createCheckoutSession: async () => { throw new Error("must reuse cs_pro_f"); },
      },
    );
    assert.equal(reusedF, "https://checkout.stripe.test/pro_f");

    const switchedExpired: string[] = [];
    const switchedToBiz = await buildCheckoutUrl(
      { id: USER_F, email: "f@atomivid.test" },
      {
        planId: "business",
        priceId: PRICE_BUSINESS,
        siteUrl: SITE_URL,
        checkoutStore: makePgCheckoutStore(svc2),
        getExistingCustomerId: async () => "cus_f",
        retrieveCustomer: async () => ({ id: "cus_f", deleted: false, metadata: { supabase_user_id: USER_F } }),
        retrieveCheckoutSession: async (id): Promise<OpenCheckoutSessionSummary> => ({
          id, status: "open", mode: "subscription", url: "https://checkout.stripe.test/pro_f",
          client_reference_id: USER_F, priceId: PRICE_PRO, created: 200,
        }),
        listCustomerSubscriptions: async () => [],
        listOpenCheckoutSessions: async () => [],
        expireCheckoutSession: async (id) => { switchedExpired.push(id); },
        createCheckoutSession: async () => ({ id: "cs_biz_f", url: "https://checkout.stripe.test/biz_f" } as never),
      },
    );
    assert.equal(switchedToBiz, "https://checkout.stripe.test/biz_f");
    assert.deepEqual(switchedExpired, ["cs_pro_f"]);
    console.log("PASS [6/7]: Session reuse & plan switch (expire old -> acquire fresh attempt)");

    // =========================================================================
    // TEST 7: Transactional Webhooks (ACID, dedupe, concurrent 503, reclaim, stale claim, failure release, out-of-order, cross-account)
    // =========================================================================
    const sdk = new Stripe("sk_test_x");
    const makeWebhookReq = (id: string, type: string, obj: object) => {
      const payload = JSON.stringify({ id, type, data: { object: obj } });
      return new Request("https://atomivid.local.test/api/stripe/webhook", {
        method: "POST",
        body: payload,
        headers: { "stripe-signature": sdk.webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET }) },
      });
    };

    const stripeSubs = new Map<string, Record<string, unknown>>([
      ["sub_c_1", {
        id: "sub_c_1", customer: "cus_c", status: "active",
        metadata: { supabase_user_id: USER_C }, cancel_at_period_end: false,
        items: { data: [{ current_period_end: 1800000000, price: { id: PRICE_STARTER } }] },
      }],
    ]);

    const makeWhDeps = (client: Client, opts?: { onRetrieve?: (subId: string) => Promise<void> }) => ({
      stripe: () => ({
        webhooks: sdk.webhooks,
        subscriptions: {
          retrieve: async (subId: string) => {
            if (opts?.onRetrieve) await opts.onRetrieve(subId);
            const sub = stripeSubs.get(subId);
            if (!sub) throw new Error(`missing sub ${subId}`);
            return sub as never;
          },
        },
      }) as never,
      service: () => makePgServiceFacade(client) as never,
      webhookSecret: () => WEBHOOK_SECRET,
      persistenceStore: () => makePgWebhookStore(client),
    });

    // 7A: Atomic checkout.session.completed -> updates public.subscriptions, completes open checkout attempt, marks event processed
    const res7A = await handleStripeWebhook(
      makeWebhookReq("evt_pg_1", "checkout.session.completed", {
        id: "cs_timeout_c", mode: "subscription", client_reference_id: USER_C, customer: "cus_c", subscription: "sub_c_1",
      }),
      makeWhDeps(svc1),
    );
    assert.equal(res7A.status, 200);
    const { rows: subC } = await adminPool.query(`select status, stripe_subscription_id, price_id from public.subscriptions where user_id = $1`, [USER_C]);
    assert.equal(subC[0].status, "active");
    assert.equal(subC[0].stripe_subscription_id, "sub_c_1");
    const { rows: attC } = await adminPool.query(`select status, fence_version from public.billing_checkout_attempts where user_id = $1`, [USER_C]);
    assert.equal(attC[0].status, "completed");
    assert.equal(Number(attC[0].fence_version), 3, "webhook completion must also advance fence_version");
    const { rows: evt1 } = await adminPool.query(`select status, attempt_count from public.stripe_webhook_events where event_id = 'evt_pg_1'`);
    assert.equal(evt1[0].status, "processed");

    // Verify User C is now blocked from starting a duplicate checkout directly inside billing_checkout_begin
    await assert.rejects(
      () => buildCheckoutUrl(
        { id: USER_C, email: "c@atomivid.test" },
        {
          planId: "pro", priceId: PRICE_PRO, siteUrl: SITE_URL,
          checkoutStore: makePgCheckoutStore(svc2),
          getExistingCustomerId: async () => "cus_c",
          createCheckoutSession: async () => { throw new Error("must be blocked by PG"); },
        },
      ),
      ExistingSubscriptionError,
    );

    // 7B: Duplicate redelivery -> 200 duplicate, 0 Stripe calls
    let dupRetrieves = 0;
    const res7B = await handleStripeWebhook(
      makeWebhookReq("evt_pg_1", "checkout.session.completed", {
        id: "cs_timeout_c", mode: "subscription", client_reference_id: USER_C, customer: "cus_c", subscription: "sub_c_1",
      }),
      makeWhDeps(svc2, { onRetrieve: async () => { dupRetrieves++; } }),
    );
    assert.equal(res7B.status, 200);
    assert.equal(dupRetrieves, 0);

    // 7C: Concurrent delivery of evt_pg_conc across 2 independent PG connections -> loser gets 503 in_progress, winner 200
    let releaseWh!: () => void;
    const whBarrier = new Promise<void>((r) => { releaseWh = r; });
    let whEntered!: () => void;
    const whEnteredP = new Promise<void>((r) => { whEntered = r; });
    let concRetrieves = 0;

    const pWh1 = handleStripeWebhook(
      makeWebhookReq("evt_pg_conc", "customer.subscription.updated", stripeSubs.get("sub_c_1")!),
      makeWhDeps(svc1, { onRetrieve: async () => { concRetrieves++; whEntered(); await whBarrier; } }),
    );
    await whEnteredP;
    const resWh2 = await handleStripeWebhook(
      makeWebhookReq("evt_pg_conc", "customer.subscription.updated", stripeSubs.get("sub_c_1")!),
      makeWhDeps(svc2, { onRetrieve: async () => { concRetrieves++; } }),
    );
    assert.equal(resWh2.status, 503, "concurrent duplicate while processing must return 503");
    releaseWh();
    const resWh1 = await pWh1;
    assert.equal(resWh1.status, 200);
    assert.equal(concRetrieves, 1);

    // 7D: Abandoned 'processing' event (lease expired) -> reclaimed on conn 2, stale conn 1 rejected (503)
    const whStore1 = makePgWebhookStore(svc1);
    const whStore2 = makePgWebhookStore(svc2);
    const claim1 = await whStore1.claimEvent({ eventId: "evt_pg_abandoned", eventType: "customer.subscription.updated", leaseSeconds: 30 });
    assert.equal(claim1.outcome, "claimed");
    await adminPool.query(
      `update public.stripe_webhook_events set lease_expires_at = now() - interval '5 seconds' where event_id = 'evt_pg_abandoned'`,
    );
    const claim2 = await whStore2.claimEvent({ eventId: "evt_pg_abandoned", eventType: "customer.subscription.updated", leaseSeconds: 30 });
    assert.equal(claim2.outcome, "reclaimed");
    assert.equal(claim2.attemptCount, 2);
    // Stale worker 1 tries to apply -> MUST fail with stale_claim_token
    const staleApply = await whStore1.applySubscription({
      eventId: "evt_pg_abandoned",
      claimToken: claim1.claimToken,
      userId: USER_C,
      stripeCustomerId: "cus_c",
      stripeSubscriptionId: "sub_c_1",
      status: "canceled",
      priceId: PRICE_STARTER,
      currentPeriodEnd: "2027-01-01T00:00:00.000Z",
      cancelAtPeriodEnd: false,
    });
    assert.deepEqual(staleApply, { applied: false, reason: "stale_claim_token" });
    // Active worker 2 completes cleanly
    const validApply = await whStore2.applySubscription({
      eventId: "evt_pg_abandoned",
      claimToken: claim2.claimToken,
      userId: USER_C,
      stripeCustomerId: "cus_c",
      stripeSubscriptionId: "sub_c_1",
      status: "active",
      priceId: PRICE_STARTER,
      currentPeriodEnd: "2027-01-01T00:00:00.000Z",
      cancelAtPeriodEnd: false,
    });
    assert.deepEqual(validApply, { applied: true, reason: "applied" });

    // 7E: Interruption before DB commit (Stripe fails) -> fenced release + 500 -> immediate retry succeeds (200)
    let failFirst = true;
    const resFail = await handleStripeWebhook(
      makeWebhookReq("evt_pg_retry", "customer.subscription.updated", stripeSubs.get("sub_c_1")!),
      makeWhDeps(svc1, { onRetrieve: async () => { if (failFirst) { failFirst = false; throw new Error("stripe_502"); } } }),
    );
    assert.equal(resFail.status, 500);
    const resRetry = await handleStripeWebhook(
      makeWebhookReq("evt_pg_retry", "customer.subscription.updated", stripeSubs.get("sub_c_1")!),
      makeWhDeps(svc2),
    );
    assert.equal(resRetry.status, 200);
    const { rows: retryEvt } = await adminPool.query(`select status, attempt_count from public.stripe_webhook_events where event_id = 'evt_pg_retry'`);
    assert.equal(retryEvt[0].status, "processed");
    assert.equal(retryEvt[0].attempt_count, 2);

    // 7F: Out-of-order / old subscription protection in SQL
    // Replace sub_c_1 with sub_c_2 (Pro active), then send delayed canceled + past_due + paused for sub_c_1
    stripeSubs.set("sub_c_2", {
      id: "sub_c_2", customer: "cus_c", status: "active",
      metadata: { supabase_user_id: USER_C }, cancel_at_period_end: false,
      items: { data: [{ current_period_end: 1850000000, price: { id: PRICE_PRO } }] },
    });
    const resReplace = await handleStripeWebhook(
      makeWebhookReq("evt_pg_replace", "customer.subscription.created", stripeSubs.get("sub_c_2")!),
      makeWhDeps(svc1),
    );
    assert.equal(resReplace.status, 200);

    for (const oldStatus of ["canceled", "incomplete_expired", "past_due", "paused", "unpaid", "incomplete"]) {
      stripeSubs.set("sub_c_1", { ...stripeSubs.get("sub_c_1")!, status: oldStatus });
      const r = await handleStripeWebhook(
        makeWebhookReq(`evt_pg_old_${oldStatus}`, "customer.subscription.updated", stripeSubs.get("sub_c_1")!),
        makeWhDeps(svc2),
      );
      assert.equal(r.status, 200);
    }
    const { rows: subCAfterOld } = await adminPool.query(
      `select stripe_subscription_id, status, price_id from public.subscriptions where user_id = $1`,
      [USER_C],
    );
    assert.equal(subCAfterOld[0].stripe_subscription_id, "sub_c_2", "old sub events must never overwrite sub_c_2");
    assert.equal(subCAfterOld[0].status, "active");
    assert.equal(subCAfterOld[0].price_id, PRICE_PRO);

    // 7G: Cross-account stripe_customer_id ownership conflict inside SQL RPC
    const claimConflict = await whStore1.claimEvent({ eventId: "evt_pg_cross", eventType: "customer.subscription.updated", leaseSeconds: 30 });
    assert.equal(claimConflict.outcome, "claimed");
    const conflictRes = await whStore1.applySubscription({
      eventId: "evt_pg_cross",
      claimToken: claimConflict.claimToken,
      userId: USER_D, // USER_D trying to hijack cus_c owned by USER_C!
      stripeCustomerId: "cus_c",
      stripeSubscriptionId: "sub_hijack",
      status: "active",
      priceId: PRICE_BUSINESS,
      currentPeriodEnd: "2027-01-01T00:00:00.000Z",
      cancelAtPeriodEnd: false,
    });
    assert.deepEqual(conflictRes, { applied: false, reason: "ownership_conflict" });
    const { rows: subD } = await adminPool.query(`select * from public.subscriptions where user_id = $1`, [USER_D]);
    assert.equal(subD.length, 0, "USER_D must not receive hijacked subscription");
    const { rows: crossEvt } = await adminPool.query(`select status, last_error_code from public.stripe_webhook_events where event_id = 'evt_pg_cross'`);
    assert.equal(crossEvt[0].status, "ignored");
    assert.equal(crossEvt[0].last_error_code, "customer_ownership_conflict");

    console.log("PASS [7/7]: Transactional Webhooks (ACID completion, dedupe, concurrent 503, reclaim, stale claim, release+retry, out-of-order, cross-account isolation)");
  } finally {
    await Promise.allSettled(openClients.map((c) => c.end()));
    await adminPool.end();
  }
}

main().catch((err) => {
  console.error("FAIL:", err);
  process.exit(1);
});
