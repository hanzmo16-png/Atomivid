import { test } from "node:test";
import assert from "node:assert/strict";
import { buildCheckoutUrl } from "./checkout";
import { CheckoutUrlMissingError } from "./checkout-error";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";

const FAKE_PRICE_ID = "price_FAKEVALUEFORTESTINGONLY";
const FAKE_SITE_URL = "https://atomivid.example.test";
const FAKE_USER = { id: "user-123", email: "user@example.test" };

test("billing page never offers another purchase when subscription verification fails", async () => {
  // Render the actual page. Only its database and Stripe action boundaries are doubled;
  // the error guard, plan cards and user-facing messages are real application code.
  const compiled = await build({
    entryPoints: ["src/app/dashboard/billing/page.tsx"], bundle: true, write: false,
    platform: "node", format: "cjs", packages: "external", jsx: "automatic",
    plugins: [{ name: "isolated-billing-boundaries", setup(builder) {
      builder.onLoad({ filter: /\/lib\/supabase\/server\.ts$/ }, () => ({ contents: `
        export async function createClient() {
          const chain = { select() { return chain }, eq() { return chain },
            async maybeSingle() { return globalThis.__billingPageQuery } };
          return { auth: { async getUser() { return { data: { user: { id: 'ordinary-subscriber' } } } } },
            from() { return chain } };
        }`, loader: "js" }));
      builder.onLoad({ filter: /\/dashboard\/billing\/actions\.ts$/ }, () => ({ contents:
        "export async function createCheckoutSession() { throw new Error('NO_STRIPE_CALLS') }; export async function createPortalSession() { throw new Error('NO_STRIPE_CALLS') }", loader: "js" }));
    } }],
  });
  const target = { exports: {} as { default?: (props: { searchParams: Promise<object> }) => Promise<ReactNode> } };
  new Function("require", "module", "exports", compiled.outputFiles[0].text)(createRequire(import.meta.url), target, target.exports);
  const fixture = globalThis as typeof globalThis & { __billingPageQuery?: unknown };
  const previous = fixture.__billingPageQuery;
  const fakeSalesEnv: Record<string, string> = {
    VERCEL_ENV: "production",
    STRIPE_SECRET_KEY: "sk_live_x",
    STRIPE_PRICE_ID_STARTER: FAKE_PRICE_ID,
    STRIPE_PRICE_ID_PRO: "price_FAKEVALUEFORTESTINGONLYB",
    STRIPE_PRICE_ID_BUSINESS: "price_FAKEVALUEFORTESTINGONLYC",
  };
  const previousEnv: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(fakeSalesEnv)) {
    previousEnv[key] = process.env[key];
    process.env[key] = value;
  }
  try {
    for (const data of [null, { status: "active", price_id: FAKE_PRICE_ID }]) {
      for (const query of [{}, { checkout: "success" }]) {
        fixture.__billingPageQuery = { data, error: { code: "42501", message: "private upstream detail" } };
        const html = renderToStaticMarkup(await target.exports.default!({ searchParams: Promise.resolve(query) }));
        assert.match(html, /No pudimos verificar tu suscripción/);
        assert.match(html, /No vuelvas a pagar/);
        assert.match(html, /href="\/dashboard\/billing"/);
        assert.match(html, /Volver a consultar/);
        assert.doesNotMatch(
          html,
          /Elegir (Starter|Pro|Business)|Pagos aún no habilitados|Administrar suscripción|Tu suscripción está siendo procesada|Estamos confirmando tu pago|private upstream detail/,
        );
      }
    }
    fixture.__billingPageQuery = { data: { status: "active", price_id: null }, error: null };
    const active = renderToStaticMarkup(await target.exports.default!({ searchParams: Promise.resolve({}) }));
    assert.match(active, /Plan actual/);
    assert.match(active, /Administrar suscripción/);
    assert.doesNotMatch(active, /Elegir (Starter|Pro|Business)|No pudimos verificar/);
    fixture.__billingPageQuery = { data: null, error: null };
    const noPlan = renderToStaticMarkup(await target.exports.default!({ searchParams: Promise.resolve({}) }));
    assert.match(noPlan, /Elegir Starter/);
    assert.match(noPlan, /Elegir Pro/);
    assert.match(noPlan, /Elegir Business/);
    assert.doesNotMatch(noPlan, /Plan actual|No pudimos verificar|Pagos aún no habilitados/);
  } finally {
    if (previous === undefined) delete fixture.__billingPageQuery;
    else fixture.__billingPageQuery = previous;
    for (const [key, value] of Object.entries(previousEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("buildCheckoutUrl crea una Checkout Session simulada y devuelve su URL", async () => {
  let capturedParams: unknown = null;

  const url = await buildCheckoutUrl(FAKE_USER, {
    createCheckoutSession: async (params) => {
      capturedParams = params;
      return { url: "https://checkout.stripe.test/fake-session" } as Awaited<
        ReturnType<Parameters<typeof buildCheckoutUrl>[1]["createCheckoutSession"]>
      >;
    },
    getExistingCustomerId: async () => null,
    priceId: FAKE_PRICE_ID,
    siteUrl: FAKE_SITE_URL,
  });

  assert.equal(url, "https://checkout.stripe.test/fake-session");
  assert.deepEqual(capturedParams, {
    mode: "subscription",
    line_items: [{ price: FAKE_PRICE_ID, quantity: 1 }],
    client_reference_id: FAKE_USER.id,
    customer: undefined,
    customer_email: FAKE_USER.email,
    subscription_data: { metadata: { supabase_user_id: FAKE_USER.id } },
    success_url: `${FAKE_SITE_URL}/dashboard/billing?checkout=success`,
    cancel_url: `${FAKE_SITE_URL}/dashboard/billing?checkout=canceled`,
  });
});

test("buildCheckoutUrl reutiliza el customer existente en vez de customer_email", async () => {
  let capturedParams: unknown = null;

  await buildCheckoutUrl(FAKE_USER, {
    createCheckoutSession: async (params) => {
      capturedParams = params;
      return { url: "https://checkout.stripe.test/fake-session" } as Awaited<
        ReturnType<Parameters<typeof buildCheckoutUrl>[1]["createCheckoutSession"]>
      >;
    },
    getExistingCustomerId: async () => "cus_existing123",
    priceId: FAKE_PRICE_ID,
    siteUrl: FAKE_SITE_URL,
  });

  const params = capturedParams as { customer?: string; customer_email?: string };
  assert.equal(params.customer, "cus_existing123");
  assert.equal(params.customer_email, undefined);
});

test("buildCheckoutUrl lanza CheckoutUrlMissingError si Stripe no devuelve session.url", async () => {
  await assert.rejects(
    () =>
      buildCheckoutUrl(FAKE_USER, {
        createCheckoutSession: async () =>
          ({ url: null }) as Awaited<
            ReturnType<Parameters<typeof buildCheckoutUrl>[1]["createCheckoutSession"]>
          >,
        getExistingCustomerId: async () => null,
        priceId: FAKE_PRICE_ID,
        siteUrl: FAKE_SITE_URL,
      }),
    CheckoutUrlMissingError,
  );
});

test("buildCheckoutUrl propaga el error si la búsqueda del customer falla", async () => {
  await assert.rejects(
    () =>
      buildCheckoutUrl(FAKE_USER, {
        createCheckoutSession: async () => {
          throw new Error("no debería llamarse a Stripe si falló Supabase antes");
        },
        getExistingCustomerId: async () => {
          throw new Error("fallo simulado de Supabase");
        },
        priceId: FAKE_PRICE_ID,
        siteUrl: FAKE_SITE_URL,
      }),
    /fallo simulado de Supabase/,
  );
});

test("buildCheckoutUrl envía idempotencyKey determinista a Stripe para absorber reintentos y doble clic", async () => {
  const keys: Array<string | undefined> = [];
  const fixedNow = () => 1_766_400_000_000;
  for (let i = 0; i < 2; i++) {
    await buildCheckoutUrl(FAKE_USER, {
      createCheckoutSession: async (_params, options) => {
        keys.push(options?.idempotencyKey);
        return { url: "https://checkout.stripe.test/fake-session" } as Awaited<
          ReturnType<Parameters<typeof buildCheckoutUrl>[1]["createCheckoutSession"]>
        >;
      },
      getExistingCustomerId: async () => "cus_existing123",
      priceId: FAKE_PRICE_ID,
      siteUrl: FAKE_SITE_URL,
      now: fixedNow,
    } as Parameters<typeof buildCheckoutUrl>[1]);
  }
  assert.ok(keys[0] && keys[0].length >= 16, "debe enviar una idempotencyKey no vacía");
  assert.equal(keys[0], keys[1], "reintentos en la misma ventana deben compartir exactamente la misma idempotencyKey");
});

test("billing page never shows false confirmation on ?checkout=success and fails closed for paused, incomplete, unknown and auth error states", async () => {
  const compiled = await build({
    entryPoints: ["src/app/dashboard/billing/page.tsx"], bundle: true, write: false,
    platform: "node", format: "cjs", packages: "external", jsx: "automatic",
    plugins: [{ name: "isolated-billing-boundaries-states", setup(builder) {
      builder.onLoad({ filter: /\/lib\/supabase\/server\.ts$/ }, () => ({ contents: `
        export async function createClient() {
          const chain = { select() { return chain }, eq() { return chain },
            async maybeSingle() { return globalThis.__billingPageQuery } };
          return { auth: { async getUser() { return globalThis.__billingAuthQuery ?? { data: { user: { id: 'ordinary-subscriber' } }, error: null } } },
            from() { return chain } };
        }`, loader: "js" }));
      builder.onLoad({ filter: /\/dashboard\/billing\/actions\.ts$/ }, () => ({ contents:
        "export async function createCheckoutSession() { throw new Error('NO_STRIPE_CALLS') }; export async function createPortalSession() { throw new Error('NO_STRIPE_CALLS') }", loader: "js" }));
    } }],
  });
  const target = { exports: {} as { default?: (props: { searchParams: Promise<object> }) => Promise<ReactNode> } };
  new Function("require", "module", "exports", compiled.outputFiles[0].text)(createRequire(import.meta.url), target, target.exports);
  const fixture = globalThis as typeof globalThis & { __billingPageQuery?: unknown; __billingAuthQuery?: unknown };
  const prevQuery = fixture.__billingPageQuery;
  const prevAuth = fixture.__billingAuthQuery;
  const fakeSalesEnv: Record<string, string> = {
    VERCEL_ENV: "production",
    STRIPE_SECRET_KEY: "sk_live_x",
    STRIPE_PRICE_ID_STARTER: FAKE_PRICE_ID,
    STRIPE_PRICE_ID_PRO: "price_FAKEVALUEFORTESTINGONLYB",
    STRIPE_PRICE_ID_BUSINESS: "price_FAKEVALUEFORTESTINGONLYC",
  };
  const previousEnv: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(fakeSalesEnv)) {
    previousEnv[key] = process.env[key];
    process.env[key] = value;
  }
  try {
    // 1. ?checkout=success without active subscription must NOT render a green confirmation alert
    fixture.__billingAuthQuery = { data: { user: { id: "ordinary-subscriber" } }, error: null };
    fixture.__billingPageQuery = { data: null, error: null };
    const pendingReturn = renderToStaticMarkup(await target.exports.default!({ searchParams: Promise.resolve({ checkout: "success" }) }));
    assert.doesNotMatch(pendingReturn, /¡Listo! Tu suscripción está siendo procesada/);
    assert.doesNotMatch(pendingReturn, /Elegir (Starter|Pro|Business)/);
    assert.match(pendingReturn, /confirmación/i);
    assert.match(pendingReturn, /Actualizar estado/);

    // 2. ?checkout=success combined with past_due must NOT claim payment success
    fixture.__billingPageQuery = { data: { status: "past_due", price_id: FAKE_PRICE_ID }, error: null };
    const pastDueReturn = renderToStaticMarkup(await target.exports.default!({ searchParams: Promise.resolve({ checkout: "success" }) }));
    assert.doesNotMatch(pastDueReturn, /¡Listo!|Tu suscripción está activa|Elegir (Starter|Pro|Business)/);
    assert.match(pastDueReturn, /Administrar suscripción/);

    // 3. paused subscription must block new checkout and route to portal
    fixture.__billingPageQuery = { data: { status: "paused", price_id: FAKE_PRICE_ID }, error: null };
    const pausedHtml = renderToStaticMarkup(await target.exports.default!({ searchParams: Promise.resolve({}) }));
    assert.match(pausedHtml, /pausada/i);
    assert.match(pausedHtml, /Administrar suscripción/);
    assert.doesNotMatch(pausedHtml, /Elegir (Starter|Pro|Business)/);

    // 4. incomplete subscription must block new checkout until Stripe confirms or expires
    fixture.__billingPageQuery = { data: { status: "incomplete", price_id: FAKE_PRICE_ID }, error: null };
    const incompleteHtml = renderToStaticMarkup(await target.exports.default!({ searchParams: Promise.resolve({}) }));
    assert.match(incompleteHtml, /pendiente/i);
    assert.doesNotMatch(incompleteHtml, /Elegir (Starter|Pro|Business)/);

    // 5. unknown status must fail closed and never offer another purchase
    fixture.__billingPageQuery = { data: { status: "unrecognized_future_status", price_id: FAKE_PRICE_ID }, error: null };
    const unknownHtml = renderToStaticMarkup(await target.exports.default!({ searchParams: Promise.resolve({}) }));
    assert.match(unknownHtml, /No pudimos verificar tu suscripción/);
    assert.doesNotMatch(unknownHtml, /Elegir (Starter|Pro|Business)/);

    // 6. canceled / incomplete_expired allow choosing a new plan cleanly
    for (const terminalStatus of ["canceled", "incomplete_expired"]) {
      fixture.__billingPageQuery = { data: { status: terminalStatus, price_id: FAKE_PRICE_ID }, error: null };
      const terminalHtml = renderToStaticMarkup(await target.exports.default!({ searchParams: Promise.resolve({}) }));
      assert.match(terminalHtml, /Elegir Starter/, terminalStatus);
      assert.doesNotMatch(terminalHtml, /Plan actual/, terminalStatus);
    }

    // 7. auth.getUser() failure must fail closed and never offer checkout
    fixture.__billingAuthQuery = { data: { user: null }, error: { message: "private auth upstream error" } };
    fixture.__billingPageQuery = { data: null, error: null };
    const authFailHtml = renderToStaticMarkup(await target.exports.default!({ searchParams: Promise.resolve({}) }));
    assert.match(authFailHtml, /No pudimos verificar tu suscripción/);
    assert.doesNotMatch(authFailHtml, /Elegir (Starter|Pro|Business)|private auth upstream error/);
  } finally {
    if (prevQuery === undefined) delete fixture.__billingPageQuery;
    else fixture.__billingPageQuery = prevQuery;
    if (prevAuth === undefined) delete fixture.__billingAuthQuery;
    else fixture.__billingAuthQuery = prevAuth;
    for (const [key, value] of Object.entries(previousEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("buildCheckoutUrl deduplica solicitudes concurrentes del mismo plan y rechaza plan concurrente distinto", async () => {
  const { ConcurrentCheckoutError } = await import("./checkout-error");
  let stripeCalls = 0;
  let releaseStripe!: () => void;
  const gate = new Promise<void>((resolve) => { releaseStripe = resolve; });

  const makeDeps = (priceId: string) => ({
    createCheckoutSession: async () => {
      stripeCalls++;
      await gate;
      return { url: "https://checkout.stripe.test/single-session" } as Awaited<
        ReturnType<Parameters<typeof buildCheckoutUrl>[1]["createCheckoutSession"]>
      >;
    },
    getExistingCustomerId: async () => "cus_conc",
    priceId,
    siteUrl: FAKE_SITE_URL,
  });

  const user = { id: "user-concurrency-1", email: "conc@example.test" };
  const first = buildCheckoutUrl(user, makeDeps(FAKE_PRICE_ID));
  const duplicateSamePlan = buildCheckoutUrl(user, makeDeps(FAKE_PRICE_ID));
  await assert.rejects(
    () => buildCheckoutUrl(user, makeDeps("price_OTHER_PLAN")),
    ConcurrentCheckoutError,
  );

  releaseStripe();
  const [url1, url2] = await Promise.all([first, duplicateSamePlan]);
  assert.equal(url1, "https://checkout.stripe.test/single-session");
  assert.equal(url2, url1);
  assert.equal(stripeCalls, 1, "doble clic simultáneo solo debe invocar Stripe una vez");
});

test("buildCheckoutUrl reconcilia Stripe vs Supabase por UUID canónico (sin email) y bloquea cobros duplicados", async () => {
  const { ExistingSubscriptionError } = await import("./checkout-error");
  let checkoutCreates = 0;
  const synced: Array<{ userId: string; subId: string; customerId: string }> = [];

  const liveStripeSub = {
    id: "sub_live_webhook_delayed",
    status: "active",
    customer: "cus_live",
    metadata: { supabase_user_id: "user-reconcile" },
    items: { data: [{ current_period_end: 1800000000, price: { id: FAKE_PRICE_ID } }] },
    cancel_at_period_end: false,
  } as unknown as Parameters<NonNullable<Parameters<typeof buildCheckoutUrl>[1]["syncSubscription"]>>[1];

  // 1. Webhook demorado: Supabase tiene customerId (p. ej. status canceled), pero Stripe ya tiene suscripción active
  await assert.rejects(
    () =>
      buildCheckoutUrl(
        { id: "user-reconcile", email: "reconcile@example.test" },
        {
          createCheckoutSession: async () => {
            checkoutCreates++;
            return { url: "https://checkout.stripe.test/should-not-run" } as never;
          },
          getExistingCustomerId: async () => "cus_live",
          listCustomerSubscriptions: async () => [liveStripeSub],
          syncSubscription: async (userId, sub, customerId) => {
            synced.push({ userId, subId: sub.id, customerId });
          },
          priceId: FAKE_PRICE_ID,
          siteUrl: FAKE_SITE_URL,
        },
      ),
    ExistingSubscriptionError,
  );
  assert.equal(checkoutCreates, 0);
  assert.deepEqual(synced, [{ userId: "user-reconcile", subId: "sub_live_webhook_delayed", customerId: "cus_live" }]);

  // 2. Cliente huérfano en Stripe encontrado por UUID canónico (sin fila en Supabase) con suscripción paused: bloquea incluso si falla el sync
  await assert.rejects(
    () =>
      buildCheckoutUrl(
        { id: "user-reconcile", email: "reconcile@example.test" },
        {
          createCheckoutSession: async () => {
            checkoutCreates++;
            return { url: "https://checkout.stripe.test/should-not-run" } as never;
          },
          getExistingCustomerId: async () => null,
          searchCustomersByUserId: async () => [{ id: "cus_orphan", metadata: { supabase_user_id: "user-reconcile" } }],
          listCustomerSubscriptions: async () => [{ ...liveStripeSub, status: "paused" }],
          syncSubscription: async () => {
            throw new Error("sync best-effort failure must not unblock duplicate checkout");
          },
          priceId: FAKE_PRICE_ID,
          siteUrl: FAKE_SITE_URL,
        },
      ),
    ExistingSubscriptionError,
  );
  assert.equal(checkoutCreates, 0);

  // 3. Fallo de lectura hacia Stripe: fail-closed, nunca crea Checkout a ciegas
  await assert.rejects(
    () =>
      buildCheckoutUrl(
        { id: "user-reconcile", email: "reconcile@example.test" },
        {
          createCheckoutSession: async () => {
            checkoutCreates++;
            return { url: "https://checkout.stripe.test/should-not-run" } as never;
          },
          getExistingCustomerId: async () => "cus_live",
          listCustomerSubscriptions: async () => {
            throw new Error("Stripe timeout");
          },
          priceId: FAKE_PRICE_ID,
          siteUrl: FAKE_SITE_URL,
        },
      ),
    /Stripe timeout/,
  );
  assert.equal(checkoutCreates, 0);
});

test("buildCheckoutUrl reutiliza sesión open del mismo plan y expira sesión open de otro plan", async () => {
  let checkoutCreates = 0;
  const expired: string[] = [];

  // Mismo precio -> reutiliza URL sin crear segunda sesión
  const reusedUrl = await buildCheckoutUrl(
    { id: "user-open-1", email: "open@example.test" },
    {
      createCheckoutSession: async () => {
        checkoutCreates++;
        return { url: "https://checkout.stripe.test/new-session" } as never;
      },
      getExistingCustomerId: async () => "cus_open",
      listCustomerSubscriptions: async () => [],
      listOpenCheckoutSessions: async () => [
        { id: "cs_open_same", status: "open", mode: "subscription", url: "https://checkout.stripe.test/existing-open", client_reference_id: "user-open-1", priceId: FAKE_PRICE_ID },
      ],
      expireCheckoutSession: async (id) => { expired.push(id); },
      priceId: FAKE_PRICE_ID,
      siteUrl: FAKE_SITE_URL,
    },
  );
  assert.equal(reusedUrl, "https://checkout.stripe.test/existing-open");
  assert.equal(checkoutCreates, 0);
  assert.equal(expired.length, 0);

  // Precio distinto -> expira la sesión open anterior antes de crear la nueva
  const freshUrl = await buildCheckoutUrl(
    { id: "user-open-2", email: "open2@example.test" },
    {
      createCheckoutSession: async () => {
        checkoutCreates++;
        return { url: "https://checkout.stripe.test/fresh-pro" } as never;
      },
      getExistingCustomerId: async () => "cus_open2",
      listCustomerSubscriptions: async () => [],
      listOpenCheckoutSessions: async () => [
        { id: "cs_open_old_starter", status: "open", mode: "subscription", url: "https://checkout.stripe.test/old-starter", client_reference_id: "user-open-2", priceId: FAKE_PRICE_ID },
      ],
      expireCheckoutSession: async (id) => { expired.push(id); },
      priceId: "price_FAKE_PRO",
      siteUrl: FAKE_SITE_URL,
    },
  );
  assert.equal(freshUrl, "https://checkout.stripe.test/fresh-pro");
  assert.equal(checkoutCreates, 1);
  assert.deepEqual(expired, ["cs_open_old_starter"]);
});

test("createCheckoutSession server action bloquea authError, estados no-terminales, error de Supabase, plan inválido y desfase Stripe→Supabase paginado", async () => {
  const compiled = await build({
    entryPoints: ["src/app/dashboard/billing/actions.ts"], bundle: true, write: false,
    platform: "node", format: "cjs", packages: "external",
    plugins: [{ name: "isolated-actions-boundaries", setup(builder) {
      builder.onResolve({ filter: /^next\/(navigation|headers)$/ }, (args) => ({ path: args.path, namespace: "next-stub" }));
      builder.onLoad({ filter: /.*/, namespace: "next-stub" }, (args) => ({
        contents: args.path === "next/navigation"
          ? "export function redirect(url) { const e = new Error('REDIRECT'); e.redirectUrl = url; throw e; }"
          : "export async function cookies() { return { get() { return undefined } } }; export async function headers() { return { get() { return 'https://atomivid.example.test' } } }",
        loader: "js",
      }));
      builder.onLoad({ filter: /\/lib\/supabase\/server\.ts$/ }, () => ({ contents: `
        export async function createClient() {
          return { auth: { async getUser() { return globalThis.__actionAuth } } };
        }`, loader: "js" }));
      builder.onLoad({ filter: /\/lib\/supabase\/service\.ts$/ }, () => ({ contents: `
        export function createServiceClient() {
          const chain = { select() { return chain }, eq() { return chain },
            async maybeSingle() { return globalThis.__actionSubQuery } };
          return {
            from(table) {
              if (table === "marketing_events") return { async upsert() { return { error: null } } };
              return {
                ...chain,
                async upsert(row) { globalThis.__actionUpserts.push(row); return { error: null } },
                update(row) { return { eq() { return { async eq() { globalThis.__actionUpserts.push(row); return { error: null } } } } } },
              };
            },
            async rpc(fn, args) {
              if (fn === "billing_checkout_begin") {
                return {
                  data: {
                    action: "acquired",
                    attempt_id: "00000000-0000-4000-8000-000000000001",
                    plan_id: args.p_plan_id,
                    price_id: args.p_price_id,
                    idempotency_key: "billing:checkout:00000000-0000-4000-8000-000000000001",
                    stripe_customer_id: globalThis.__actionSubQuery?.data?.stripe_customer_id ?? null,
                    stripe_session_id: null,
                    checkout_url: null,
                    lock_token: "00000000-0000-4000-8000-000000000002",
                    fence_version: 1,
                  },
                  error: null,
                };
              }
              return { data: { ok: true }, error: null };
            },
          };
        }`, loader: "js" }));
      builder.onLoad({ filter: /\/lib\/stripe\/client\.ts$/ }, () => ({ contents: `
        export function getStripe() { return globalThis.__actionStripe }`, loader: "js" }));
    } }],
  });
  const mod = { exports: {} as { createCheckoutSession?: (planId: string) => Promise<void> } };
  new Function("require", "module", "exports", compiled.outputFiles[0].text)(createRequire(import.meta.url), mod, mod.exports);

  const g = globalThis as typeof globalThis & {
    __actionAuth?: unknown;
    __actionSubQuery?: unknown;
    __actionStripe?: unknown;
    __actionUpserts?: unknown[];
  };
  const prevEnv: Record<string, string | undefined> = {};
  const fakeEnv = {
    VERCEL_ENV: "production",
    STRIPE_SECRET_KEY: "sk_live_x",
    STRIPE_PRICE_ID_STARTER: FAKE_PRICE_ID,
    STRIPE_PRICE_ID_PRO: "price_FAKE_PRO",
    STRIPE_PRICE_ID_BUSINESS: "price_FAKE_BUSINESS",
  };
  for (const [k, v] of Object.entries(fakeEnv)) { prevEnv[k] = process.env[k]; process.env[k] = v; }

  const captureRedirect = async (planId: string): Promise<string> => {
    try {
      await mod.exports.createCheckoutSession!(planId);
      throw new Error("expected redirect");
    } catch (e) {
      const url = (e as { redirectUrl?: string }).redirectUrl;
      assert.ok(url, `expected redirectUrl, got ${String(e)}`);
      return decodeURIComponent(url);
    }
  };

  let stripeCreateCalls = 0;
  g.__actionUpserts = [];
  g.__actionStripe = {
    checkout: { sessions: { create: async () => { stripeCreateCalls++; return { id: "cs_x", url: "https://checkout.stripe.test/x" }; }, list: async () => ({ data: [], has_more: false }), expire: async () => ({}) } },
    subscriptions: { list: async () => ({ data: [], has_more: false }), search: async () => ({ data: [], has_more: false }) },
    customers: { retrieve: async (id: string) => ({ id, deleted: false, metadata: { supabase_user_id: "u-act" } }), search: async () => ({ data: [], has_more: false }), create: async () => ({ id: "cus_new", metadata: { supabase_user_id: "u-act" } }) },
  };

  try {
    // 1. Auth error blocks safely
    g.__actionAuth = { data: { user: null }, error: { message: "auth down" } };
    assert.match(await captureRedirect("starter"), /No iniciamos ningún cobro/);
    assert.equal(stripeCreateCalls, 0);

    // 2. Invalid planId rejected before DB/Stripe
    g.__actionAuth = { data: { user: { id: "u-act", email: "act@example.test" } }, error: null };
    assert.match(await captureRedirect("enterprise_invalid"), /plan seleccionado no es válido/i);
    assert.equal(stripeCreateCalls, 0);

    // 3. Supabase error blocks safely without Stripe call
    g.__actionSubQuery = { data: null, error: { code: "08006", message: "db down" } };
    assert.match(await captureRedirect("starter"), /No iniciamos ningún cobro/);
    assert.equal(stripeCreateCalls, 0);

    // 4. Every non-terminal or unknown status blocks without Stripe call
    for (const status of ["active", "trialing", "past_due", "unpaid", "paused", "incomplete", "future_unknown"]) {
      g.__actionSubQuery = { data: { status, stripe_customer_id: "cus_1" }, error: null };
      const url = await captureRedirect("starter");
      assert.match(url, /No iniciamos un nuevo cobro/, status);
      assert.equal(stripeCreateCalls, 0, status);
    }

    // 5. Stripe-Supabase mismatch on PAGE 2 of paginated subscriptions.list blocks AND self-heals Supabase
    g.__actionSubQuery = { data: { status: "canceled", stripe_customer_id: "cus_drift" }, error: null };
    let listPageCalls = 0;
    g.__actionStripe = {
      checkout: { sessions: { create: async () => { stripeCreateCalls++; return { id: "cs_x", url: "https://checkout.stripe.test/x" }; }, list: async () => ({ data: [], has_more: false }), expire: async () => ({}) } },
      subscriptions: {
        search: async () => ({ data: [], has_more: false }),
        list: async ({ starting_after }: { starting_after?: string }) => {
          listPageCalls++;
          if (!starting_after) {
            return {
              has_more: true,
              data: [{
                id: "sub_old_canceled_p1",
                status: "canceled",
                customer: "cus_drift",
                metadata: { supabase_user_id: "u-act" },
                items: { data: [{ current_period_end: 1700000000, price: { id: FAKE_PRICE_ID } }] },
                cancel_at_period_end: false,
              }],
            };
          }
          return {
            has_more: false,
            data: [{
              id: "sub_drift_live_p2",
              status: "active",
              customer: "cus_drift",
              metadata: { supabase_user_id: "u-act" },
              items: { data: [{ current_period_end: 1800000000, price: { id: FAKE_PRICE_ID } }] },
              cancel_at_period_end: false,
            }],
          };
        },
      },
      customers: {
        retrieve: async (id: string) => ({ id, deleted: false, metadata: { supabase_user_id: "u-act" } }),
        search: async () => ({ data: [], has_more: false }),
      },
    };
    const driftUrl = await captureRedirect("starter");
    assert.match(driftUrl, /Ya tienes una suscripción en curso/);
    assert.equal(listPageCalls, 2, "debe paginar hasta encontrar suscripciones activas en páginas siguientes");
    assert.equal(stripeCreateCalls, 0);
    assert.equal(g.__actionUpserts.length, 1, "debe autorreparar Supabase sincronizando la suscripción viva de Stripe");
  } finally {
    delete g.__actionAuth;
    delete g.__actionSubQuery;
    delete g.__actionStripe;
    delete g.__actionUpserts;
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("adversarial: billing page verification failure never falsely claims 'tu plan no se ha modificado'", async () => {
  const compiled = await build({
    entryPoints: ["src/app/dashboard/billing/page.tsx"], bundle: true, write: false,
    platform: "node", format: "cjs", packages: "external", jsx: "automatic",
    plugins: [{ name: "isolated-honest-err", setup(builder) {
      builder.onLoad({ filter: /\/lib\/supabase\/server\.ts$/ }, () => ({ contents: `
        export async function createClient() {
          const chain = { select() { return chain }, eq() { return chain },
            async maybeSingle() { return { data: null, error: { code: "08006", message: "db unreachable" } } } };
          return { auth: { async getUser() { return { data: { user: { id: 'u-honest' } }, error: null } } },
            from() { return chain } };
        }`, loader: "js" }));
      builder.onLoad({ filter: /\/dashboard\/billing\/actions\.ts$/ }, () => ({ contents:
        "export async function createCheckoutSession() {}; export async function createPortalSession() {}", loader: "js" }));
    } }],
  });
  const mod = { exports: {} as { default?: (props: { searchParams: Promise<object> }) => Promise<ReactNode> } };
  new Function("require", "module", "exports", compiled.outputFiles[0].text)(createRequire(import.meta.url), mod, mod.exports);
  const html = renderToStaticMarkup(await mod.exports.default!({ searchParams: Promise.resolve({ checkout: "success" }) }));
  assert.match(html, /No pudimos verificar tu suscripción/);
  assert.doesNotMatch(html, /tu plan no se ha modificado/i, "when verification fails, we cannot claim the plan was not modified");
});

test("adversarial: account isolation — never links or blocks User B from User A's subscription via email, and recovers User A after email change by canonical UUID", async () => {
  const { ExistingSubscriptionError } = await import("./checkout-error");
  let checkoutCreates = 0;

  // User B shares an email with a Stripe customer belonging to User A (different UUID): User B MUST NOT be blocked or linked to User A!
  const urlForUserB = await buildCheckoutUrl(
    { id: "11111111-1111-4111-8111-11111111111b", email: "shared@example.test" },
    {
      createCheckoutSession: async (params) => {
        checkoutCreates++;
        assert.notEqual(params?.customer, "cus_belongs_to_user_A", "must NEVER attach User A's Stripe customer to User B");
        return { url: "https://checkout.stripe.test/user-b-isolated" } as never;
      },
      getExistingCustomerId: async () => null,
      searchCustomersByUserId: async () => [],
      searchSubscriptionsByUserId: async () => [],
      createCustomer: async (userId) => ({ id: `cus_canonical_${userId}`, metadata: { supabase_user_id: userId } }),
      listCustomerSubscriptions: async () => [],
      listOpenCheckoutSessions: async () => [],
      priceId: FAKE_PRICE_ID,
      siteUrl: FAKE_SITE_URL,
    },
  );
  assert.equal(urlForUserB, "https://checkout.stripe.test/user-b-isolated");
  assert.equal(checkoutCreates, 1);

  // User A changed their email (new-email@example.test) and Supabase row is missing,
  // but Stripe has an active subscription tagged with User A's canonical UUID -> MUST detect & block duplicate checkout!
  await assert.rejects(
    () =>
      buildCheckoutUrl(
        { id: "11111111-1111-4111-8111-11111111111a", email: "new-email@example.test" },
        {
          createCheckoutSession: async () => {
            checkoutCreates++;
            return { url: "https://checkout.stripe.test/should-not-happen" } as never;
          },
          getExistingCustomerId: async () => null,
          searchCustomersByUserId: async () => [],
          searchSubscriptionsByUserId: async () => [{
            id: "sub_legacy_after_email_change",
            status: "active",
            customer: "cus_belongs_to_user_A",
            metadata: { supabase_user_id: "11111111-1111-4111-8111-11111111111a" },
            items: { data: [{ current_period_end: 1800000000, price: { id: FAKE_PRICE_ID } }] },
            cancel_at_period_end: false,
          } as never],
          listCustomerSubscriptions: async () => [],
          priceId: FAKE_PRICE_ID,
          siteUrl: FAKE_SITE_URL,
        },
      ),
    ExistingSubscriptionError,
  );
  assert.equal(checkoutCreates, 1);
});

test("adversarial: retry crossing the 2-minute idempotency window after timeout reuses open session instead of creating a duplicate (even for brand-new user)", async () => {
  let clock = 1_766_400_000_000;
  let createCalls = 0;
  const openSessions: Array<{ id: string; status: string; mode: string; url: string; client_reference_id: string; priceId: string; created: number }> = [];
  const createdCustomers = new Map<string, { id: string; metadata: Record<string, string> }>();
  const user = { id: "22222222-2222-4222-8222-222222222222", email: "timeout@example.test" };

  const deps = (): Parameters<typeof buildCheckoutUrl>[1] => ({
    getExistingCustomerId: async () => null,
    searchCustomersByUserId: async (uid) => (createdCustomers.has(uid) ? [createdCustomers.get(uid)!] : []),
    searchSubscriptionsByUserId: async () => [],
    createCustomer: async (uid) => {
      if (!createdCustomers.has(uid)) {
        createdCustomers.set(uid, { id: "cus_brand_new_canonical", metadata: { supabase_user_id: uid } });
      }
      return createdCustomers.get(uid)!;
    },
    listCustomerSubscriptions: async () => [],
    listOpenCheckoutSessions: async () => [...openSessions],
    createCheckoutSession: async (params) => {
      createCalls++;
      // Simulate Stripe accepting session cs_1 before network timeout drops the response to the caller!
      openSessions.push({
        id: `cs_accepted_${createCalls}`,
        status: "open",
        mode: "subscription",
        url: `https://checkout.stripe.test/accepted_${createCalls}`,
        client_reference_id: user.id,
        priceId: params?.line_items?.[0]?.price ?? "",
        created: Math.floor(clock / 1000),
      });
      if (createCalls === 1) {
        throw new Error("ETIMEDOUT after Stripe accepted session");
      }
      return { id: `cs_accepted_${createCalls}`, url: `https://checkout.stripe.test/accepted_${createCalls}` } as never;
    },
    priceId: FAKE_PRICE_ID,
    siteUrl: FAKE_SITE_URL,
    now: () => clock,
  });

  // Attempt 1 at t=0: Stripe accepts cs_accepted_1, then network times out
  await assert.rejects(() => buildCheckoutUrl(user, deps()), /ETIMEDOUT/);
  assert.equal(createCalls, 1);

  // Attempt 2 at t=+3 minutes (crosses the 2-minute idempotency bucket!): MUST reuse cs_accepted_1, NOT create cs_2!
  clock += 180_000;
  const recoveredUrl = await buildCheckoutUrl(user, deps());
  assert.equal(recoveredUrl, "https://checkout.stripe.test/accepted_1");
  assert.equal(createCalls, 1, "cross-window retry after timeout must reuse the open Stripe session");
});

test("adversarial: duplicate Stripe customers, AccountOwnershipMismatch isolation, and hardened buildPortalUrl recovery", async () => {
  const { buildPortalUrl } = await import("./checkout");
  const { AccountOwnershipMismatchError, ExistingSubscriptionError, NoSubscriptionError } = await import("./checkout-error");
  const userId = "33333333-3333-4333-8333-333333333333";

  // 1. Duplicate Stripe customers owned by same UUID: cus_dup_1 has canceled sub, cus_dup_2 has active sub -> MUST block checkout
  let checkoutCalls = 0;
  await assert.rejects(
    () =>
      buildCheckoutUrl(
        { id: userId, email: "dup@example.test" },
        {
          createCheckoutSession: async () => { checkoutCalls++; return { id: "cs_no", url: "https://checkout.stripe.test/no" } as never; },
          getExistingCustomerId: async () => "cus_dup_1",
          retrieveCustomer: async (id) => ({ id, deleted: false, metadata: { supabase_user_id: userId } }),
          searchCustomersByUserId: async () => [
            { id: "cus_dup_1", deleted: false, metadata: { supabase_user_id: userId } },
            { id: "cus_dup_2", deleted: false, metadata: { supabase_user_id: userId } },
          ],
          listCustomerSubscriptions: async (cid) =>
            cid === "cus_dup_1"
              ? [{ id: "sub_old", status: "canceled", customer: cid, metadata: { supabase_user_id: userId }, items: { data: [] }, cancel_at_period_end: false } as never]
              : [{ id: "sub_live_dup", status: "active", customer: cid, metadata: { supabase_user_id: userId }, items: { data: [] }, cancel_at_period_end: false } as never],
          priceId: FAKE_PRICE_ID,
          siteUrl: FAKE_SITE_URL,
        },
      ),
    ExistingSubscriptionError,
  );
  assert.equal(checkoutCalls, 0);

  // 2. Stored customer in Supabase belongs to ANOTHER user UUID -> BOTH Checkout and Portal fail closed with AccountOwnershipMismatchError
  await assert.rejects(
    () =>
      buildCheckoutUrl(
        { id: userId, email: "victim@example.test" },
        {
          createCheckoutSession: async () => { checkoutCalls++; return { id: "cs_no", url: "https://checkout.stripe.test/no" } as never; },
          getExistingCustomerId: async () => "cus_other_user",
          retrieveCustomer: async () => ({ id: "cus_other_user", deleted: false, metadata: { supabase_user_id: "99999999-9999-4999-8999-999999999999" } }),
          priceId: FAKE_PRICE_ID,
          siteUrl: FAKE_SITE_URL,
        },
      ),
    AccountOwnershipMismatchError,
  );
  let portalCalls = 0;
  await assert.rejects(
    () =>
      buildPortalUrl(
        { id: userId },
        {
          getExistingCustomerId: async () => "cus_other_user",
          retrieveCustomer: async () => ({ id: "cus_other_user", deleted: false, metadata: { supabase_user_id: "99999999-9999-4999-8999-999999999999" } }),
          createPortalSession: async () => { portalCalls++; return { url: "https://billing.stripe.test/leak" }; },
          siteUrl: FAKE_SITE_URL,
        },
      ),
    AccountOwnershipMismatchError,
  );
  assert.equal(portalCalls, 0);

  // 3. Legitimate customer with missing Supabase stripe_customer_id (webhook lag) recovers Portal via canonical UUID & self-heals DB
  const syncedPortal: string[] = [];
  const portalUrl = await buildPortalUrl(
    { id: userId },
    {
      getExistingCustomerId: async () => null,
      searchCustomersByUserId: async () => [],
      searchSubscriptionsByUserId: async () => [{
        id: "sub_portal_recover",
        status: "active",
        customer: "cus_legit_recovered",
        metadata: { supabase_user_id: userId },
        items: { data: [{ current_period_end: 1800000000, price: { id: FAKE_PRICE_ID } }] },
        cancel_at_period_end: false,
      } as never],
      listCustomerSubscriptions: async () => [],
      syncSubscription: async (_uid, sub) => { syncedPortal.push(sub.id); },
      createPortalSession: async (cid, returnUrl) => {
        assert.equal(cid, "cus_legit_recovered");
        assert.equal(returnUrl, `${FAKE_SITE_URL}/dashboard/billing`);
        return { url: "https://billing.stripe.test/portal-recovered" };
      },
      siteUrl: FAKE_SITE_URL,
    },
  );
  assert.equal(portalUrl, "https://billing.stripe.test/portal-recovered");
  assert.deepEqual(syncedPortal, ["sub_portal_recover"]);

  // 4. User without canonical Stripe customer cannot open portal (NoSubscriptionError)
  await assert.rejects(
    () =>
      buildPortalUrl(
        { id: "44444444-4444-4444-8444-444444444444" },
        {
          getExistingCustomerId: async () => null,
          searchCustomersByUserId: async () => [],
          searchSubscriptionsByUserId: async () => [],
          createPortalSession: async () => ({ url: "https://billing.stripe.test/nope" }),
          siteUrl: FAKE_SITE_URL,
        },
      ),
    NoSubscriptionError,
  );
});

test("adversarial: post-create open-session convergence across simulated separate serverless instances keeps exactly one winner", async () => {
  const { ConcurrentCheckoutError } = await import("./checkout-error");
  // Simulate two separate serverless instances (separate module states via esbuild bundles) hitting Stripe concurrently
  const compiled = await build({
    entryPoints: ["src/lib/billing/checkout.ts"], bundle: true, write: false,
    platform: "node", format: "cjs", packages: "external",
  });
  const loadIsolatedInstance = () => {
    const m = { exports: {} as { buildCheckoutUrl: typeof buildCheckoutUrl } };
    new Function("require", "module", "exports", compiled.outputFiles[0].text)(createRequire(import.meta.url), m, m.exports);
    return m.exports.buildCheckoutUrl;
  };
  const instanceA = loadIsolatedInstance();
  const instanceB = loadIsolatedInstance();

  const user = { id: "55555555-5555-4555-8555-555555555555", email: "race@example.test" };
  const openSessions: Array<{ id: string; status: string; mode: string; url: string; client_reference_id: string; priceId: string; created: number }> = [];
  const expiredIds: string[] = [];
  let bothCreatedCount = 0;
  let releaseBoth!: () => void;
  const barrier = new Promise<void>((resolve) => { releaseBoth = resolve; });

  const makeSharedStripeDeps = (priceId: string, sessionId: string, created: number): Parameters<typeof buildCheckoutUrl>[1] => ({
    getExistingCustomerId: async () => "cus_shared_race",
    retrieveCustomer: async () => ({ id: "cus_shared_race", deleted: false, metadata: { supabase_user_id: user.id } }),
    listCustomerSubscriptions: async () => [],
    listOpenCheckoutSessions: async () => openSessions.filter((s) => s.status === "open"),
    expireCheckoutSession: async (id) => {
      expiredIds.push(id);
      const found = openSessions.find((s) => s.id === id);
      if (found) found.status = "expired";
    },
    createCheckoutSession: async () => {
      openSessions.push({
        id: sessionId,
        status: "open",
        mode: "subscription",
        url: `https://checkout.stripe.test/${sessionId}`,
        client_reference_id: user.id,
        priceId,
        created,
      });
      bothCreatedCount++;
      if (bothCreatedCount === 2) releaseBoth();
      await barrier;
      return { id: sessionId, url: `https://checkout.stripe.test/${sessionId}` } as never;
    },
    priceId,
    siteUrl: FAKE_SITE_URL,
  });

  // Instance A starts Starter (earlier created=1000) and Instance B starts Pro (later created=1001) simultaneously
  const [resA, resB] = await Promise.allSettled([
    instanceA(user, makeSharedStripeDeps("price_STARTER", "cs_01_starter", 1000)),
    instanceB(user, makeSharedStripeDeps("price_PRO", "cs_02_pro", 1001)),
  ]);

  assert.equal(resA.status, "fulfilled");
  assert.equal((resA as PromiseFulfilledResult<string>).value, "https://checkout.stripe.test/cs_01_starter");
  assert.equal(resB.status, "rejected");
  assert.equal(((resB as PromiseRejectedResult).reason as Error).name, ConcurrentCheckoutError.name);
  const remainingOpen = openSessions.filter((s) => s.status === "open");
  assert.equal(remainingOpen.length, 1, "exactly one open Checkout Session may remain");
  assert.equal(remainingOpen[0].id, "cs_01_starter");
  assert.ok(expiredIds.includes("cs_02_pro"));
});

test("commercial lifecycle: full 12-step Reels journey preserves Starter $19/15, Pro $49/30+5, Business $129/60+15", async () => {
  const StripeSdk = (await import("stripe")).default;
  const { PLAN_CONFIGS } = await import("./plans");
  const { handleStripeWebhook } = await import("./webhook");
  const { assertCanGenerate } = await import("./quota");
  const { buildPortalUrl } = await import("./checkout");
  const { ExistingSubscriptionError } = await import("./checkout-error");

  // Step 1: Verified commercial plans untouched
  assert.deepEqual(
    {
      starter: [PLAN_CONFIGS.starter.priceUsdPerMonth, PLAN_CONFIGS.starter.monthlyNormalLimit, PLAN_CONFIGS.starter.monthlyAvatarLimit],
      pro: [PLAN_CONFIGS.pro.priceUsdPerMonth, PLAN_CONFIGS.pro.monthlyNormalLimit, PLAN_CONFIGS.pro.monthlyAvatarLimit],
      business: [PLAN_CONFIGS.business.priceUsdPerMonth, PLAN_CONFIGS.business.monthlyNormalLimit, PLAN_CONFIGS.business.monthlyAvatarLimit],
    },
    { starter: [19, 15, 0], pro: [49, 30, 5], business: [129, 60, 15] },
  );

  const prevEnv = {
    STRIPE_PRICE_ID_STARTER: process.env.STRIPE_PRICE_ID_STARTER,
    STRIPE_PRICE_ID_PRO: process.env.STRIPE_PRICE_ID_PRO,
    STRIPE_PRICE_ID_BUSINESS: process.env.STRIPE_PRICE_ID_BUSINESS,
  };
  process.env.STRIPE_PRICE_ID_STARTER = "price_S_LIFE";
  process.env.STRIPE_PRICE_ID_PRO = "price_P_LIFE";
  process.env.STRIPE_PRICE_ID_BUSINESS = "price_B_LIFE";

  try {
    const sdk = new StripeSdk("sk_test_local_only");
    const userId = "66666666-6666-4666-8666-666666666666";
    const state: { dbSub: Record<string, unknown> | null; monthlyReelsUsed: number } = {
      dbSub: null,
      monthlyReelsUsed: 0,
    };

    const fakeService = {
      from: (table: string) => {
        if (table === "marketing_events") return { upsert: async () => ({ error: null }) };
        if (table === "video_requests") {
          const q = {
            select: () => q,
            eq: () => q,
            in: () => q,
            or: () => q,
            neq: () => q,
            then: (resolve: (value: { count: number; error: null }) => unknown) =>
              Promise.resolve({ count: state.monthlyReelsUsed, error: null }).then(resolve),
          };
          return q;
        }
        return {
          select: () => ({
            eq: (col: string, val: string) => ({
              maybeSingle: async () => {
                if (!state.dbSub) return { data: null, error: null };
                if (col === "user_id" && state.dbSub.user_id === val) return { data: state.dbSub, error: null };
                if (col === "stripe_customer_id" && state.dbSub.stripe_customer_id === val) return { data: state.dbSub, error: null };
                return { data: null, error: null };
              },
            }),
          }),
          upsert: async (row: Record<string, unknown>, opts?: { ignoreDuplicates?: boolean }) => {
            if (opts?.ignoreDuplicates && state.dbSub) return { error: null };
            state.dbSub = { ...row };
            return { error: null };
          },
          update: (row: Record<string, unknown>) => ({
            eq: (_c1: string, u: string) => ({
              eq: async (_c2: string, subId: string) => {
                if (state.dbSub && state.dbSub.user_id === u && state.dbSub.stripe_subscription_id === subId) state.dbSub = { ...row };
                return { error: null };
              },
            }),
          }),
        };
      },
    };

    const stripeSubs = new Map<string, Record<string, unknown>>();
    const sendWebhook = async (id: string, type: string, object: Record<string, unknown>) => {
      const payload = JSON.stringify({ id, type, data: { object } });
      const req = new Request("https://example.test/api/stripe/webhook", {
        method: "POST",
        body: payload,
        headers: { "stripe-signature": sdk.webhooks.generateTestHeaderString({ payload, secret: "whsec_life" }) },
      });
      const res = await handleStripeWebhook(req, {
        stripe: () => ({
          webhooks: sdk.webhooks,
          subscriptions: { retrieve: async (sid: string) => stripeSubs.get(sid) } as never,
        }),
        service: () => fakeService as never,
        webhookSecret: () => "whsec_life",
      });
      assert.equal(res.status, 200, `${type} should return 200`);
    };

    // Step 2: Checkout creates canonical customer and session
    const checkoutUrl = await buildCheckoutUrl(
      { id: userId, email: "life@example.test" },
      {
        getExistingCustomerId: async () => (state.dbSub?.stripe_customer_id as string | null) ?? null,
        createCustomer: async (uid) => ({ id: "cus_life_1", deleted: false, metadata: { supabase_user_id: uid } }),
        bindCustomerId: async (uid, cid) => {
          if (!state.dbSub) state.dbSub = { user_id: uid, stripe_customer_id: cid, status: "none" };
        },
        listCustomerSubscriptions: async () => [...stripeSubs.values()] as never,
        listOpenCheckoutSessions: async () => [],
        createCheckoutSession: async () => ({ id: "cs_life_1", url: "https://checkout.stripe.test/life_1" } as never),
        priceId: "price_S_LIFE",
        siteUrl: FAKE_SITE_URL,
      },
    );
    assert.equal(checkoutUrl, "https://checkout.stripe.test/life_1");

    // Step 3 & 4: Payment confirmed -> webhook activates Starter subscription
    stripeSubs.set("sub_life_1", {
      id: "sub_life_1", customer: "cus_life_1", status: "active",
      metadata: { supabase_user_id: userId },
      items: { data: [{ current_period_end: 1800000000, price: { id: "price_S_LIFE" } }] },
      cancel_at_period_end: false,
    });
    await sendWebhook("evt_life_1", "checkout.session.completed", {
      id: "cs_life_1", mode: "subscription", client_reference_id: userId, customer: "cus_life_1", subscription: "sub_life_1",
    });
    assert.equal(state.dbSub?.status, "active");

    // Step 5: Quota enforcement (Starter = 15 Reels)
    state.monthlyReelsUsed = 14;
    assert.equal((await assertCanGenerate(fakeService as never, userId, "visual")).allowed, true);
    state.monthlyReelsUsed = 15;
    assert.equal((await assertCanGenerate(fakeService as never, userId, "visual")).allowed, false);

    // Step 12: Duplicate purchase blocked while active
    await assert.rejects(
      () =>
        buildCheckoutUrl(
          { id: userId, email: "life@example.test" },
          {
            getExistingCustomerId: async () => "cus_life_1",
            listCustomerSubscriptions: async () => [...stripeSubs.values()] as never,
            createCheckoutSession: async () => { throw new Error("must not create duplicate"); },
            priceId: "price_P_LIFE",
            siteUrl: FAKE_SITE_URL,
          },
        ),
      ExistingSubscriptionError,
    );

    // Step 6: Renewal via invoice.paid advances current_period_end
    stripeSubs.set("sub_life_1", {
      ...stripeSubs.get("sub_life_1")!,
      items: { data: [{ current_period_end: 1802592000, price: { id: "price_S_LIFE" } }] },
    });
    await sendWebhook("evt_life_2", "invoice.paid", {
      id: "in_renew", customer: "cus_life_1", parent: { subscription_details: { subscription: "sub_life_1" } },
    });
    assert.equal(state.dbSub?.current_period_end, new Date(1802592000 * 1000).toISOString());

    // Step 7: Payment declined -> past_due blocks generation
    stripeSubs.set("sub_life_1", { ...stripeSubs.get("sub_life_1")!, status: "past_due" });
    await sendWebhook("evt_life_3", "invoice.payment_failed", {
      id: "in_fail", customer: "cus_life_1", parent: { subscription_details: { subscription: "sub_life_1" } },
    });
    assert.equal(state.dbSub?.status, "past_due");
    state.monthlyReelsUsed = 0;
    assert.equal((await assertCanGenerate(fakeService as never, userId, "visual")).allowed, false);

    // Step 10: Portal access works for legitimate customer
    const pUrl = await buildPortalUrl(
      { id: userId },
      {
        getExistingCustomerId: async () => "cus_life_1",
        retrieveCustomer: async () => ({ id: "cus_life_1", deleted: false, metadata: { supabase_user_id: userId } }),
        createPortalSession: async () => ({ url: "https://billing.stripe.test/portal_life" }),
        siteUrl: FAKE_SITE_URL,
      },
    );
    assert.equal(pUrl, "https://billing.stripe.test/portal_life");

    // Step 8: Cancellation -> canceled blocks generation
    stripeSubs.set("sub_life_1", { ...stripeSubs.get("sub_life_1")!, status: "canceled" });
    await sendWebhook("evt_life_4", "customer.subscription.deleted", stripeSubs.get("sub_life_1")!);
    assert.equal(state.dbSub?.status, "canceled");
    assert.equal((await assertCanGenerate(fakeService as never, userId, "visual")).allowed, false);

    // Step 9: Reactivation onto Pro ($49, 30 Reels) + delayed old cancel cannot overwrite replacement
    const reactivateUrl = await buildCheckoutUrl(
      { id: userId, email: "life@example.test" },
      {
        getExistingCustomerId: async () => "cus_life_1",
        retrieveCustomer: async () => ({ id: "cus_life_1", deleted: false, metadata: { supabase_user_id: userId } }),
        listCustomerSubscriptions: async () => [...stripeSubs.values()] as never,
        listOpenCheckoutSessions: async () => [],
        createCheckoutSession: async () => ({ id: "cs_life_2", url: "https://checkout.stripe.test/life_2_pro" } as never),
        priceId: "price_P_LIFE",
        siteUrl: FAKE_SITE_URL,
      },
    );
    assert.equal(reactivateUrl, "https://checkout.stripe.test/life_2_pro");

    stripeSubs.set("sub_life_2", {
      id: "sub_life_2", customer: "cus_life_1", status: "active",
      metadata: { supabase_user_id: userId },
      items: { data: [{ current_period_end: 1805184000, price: { id: "price_P_LIFE" } }] },
      cancel_at_period_end: false,
    });
    await sendWebhook("evt_life_5", "checkout.session.completed", {
      id: "cs_life_2", mode: "subscription", client_reference_id: userId, customer: "cus_life_1", subscription: "sub_life_2",
    });
    // Delayed delete from sub_life_1 must NOT cancel sub_life_2!
    await sendWebhook("evt_life_6_delayed", "customer.subscription.deleted", stripeSubs.get("sub_life_1")!);
    assert.equal(state.dbSub?.stripe_subscription_id, "sub_life_2");
    assert.equal(state.dbSub?.status, "active");
    state.monthlyReelsUsed = 29;
    assert.equal((await assertCanGenerate(fakeService as never, userId, "visual")).allowed, true);
    state.monthlyReelsUsed = 30;
    assert.equal((await assertCanGenerate(fakeService as never, userId, "visual")).allowed, false);
  } finally {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("checkoutStore: fencing before/after Stripe, safeToExpire protection, deterministic 4xx vs uncertain timeout, and RPC parsers", async () => {
  const { ConcurrentCheckoutError, SupabaseQueryError } = await import("./checkout-error");
  const {
    parseCheckoutBeginResult,
    parseFencedMutationResult,
    parseWebhookApplyResult,
    parseWebhookClaimResult,
  } = await import("./persistence");

  // 1. Parser defensive checks
  assert.throws(() => parseCheckoutBeginResult(null), SupabaseQueryError);
  assert.throws(() => parseCheckoutBeginResult({ action: "bogus" }), SupabaseQueryError);
  assert.throws(() => parseFencedMutationResult("bad"), SupabaseQueryError);
  assert.throws(() => parseWebhookClaimResult({ outcome: "bogus" }), SupabaseQueryError);
  assert.throws(() => parseWebhookApplyResult(null), SupabaseQueryError);
  assert.deepEqual(
    parseFencedMutationResult({ ok: false, reason: "stale_lock_owner", safe_to_expire: false }),
    { ok: false, reason: "stale_lock_owner", safeToExpire: false },
  );

  const baseLease = {
    attemptId: "00000000-0000-4000-8000-000000000201",
    planId: "starter" as const,
    priceId: FAKE_PRICE_ID,
    idempotencyKey: "billing:checkout:00000000-0000-4000-8000-000000000201",
    stripeCustomerId: "cus_fenced_1",
    stripeSessionId: null,
    checkoutUrl: null,
    lockToken: "00000000-0000-4000-8000-000000000202",
    fenceVersion: 1,
  };

  // 2. Interruption BEFORE Stripe: extendLease rejected -> Stripe createCheckoutSession is NEVER called
  let stripeCreateCalls = 0;
  await assert.rejects(
    () => buildCheckoutUrl(
      { id: "u-fence-1", email: "f1@example.test" },
      {
        planId: "starter",
        priceId: FAKE_PRICE_ID,
        siteUrl: FAKE_SITE_URL,
        getExistingCustomerId: async () => "cus_fenced_1",
        retrieveCustomer: async () => ({ id: "cus_fenced_1", deleted: false, metadata: { supabase_user_id: "u-fence-1" } }),
        listCustomerSubscriptions: async () => [],
        listOpenCheckoutSessions: async () => [],
        createCheckoutSession: async () => { stripeCreateCalls++; return { id: "cs_never", url: "https://checkout.stripe.test/never" } as never; },
        checkoutStore: {
          beginAttempt: async () => ({ action: "acquired", ...baseLease }),
          extendLease: async () => ({ ok: false, reason: "stale_lock_owner" }),
          recordSession: async () => ({ ok: true }),
          transitionAttempt: async () => ({ ok: true }),
        },
      },
    ),
    ConcurrentCheckoutError,
  );
  assert.equal(stripeCreateCalls, 0, "stale owner before Stripe must never call Stripe");

  // 3. Interruption AFTER Stripe with safeToExpire=false (new owner recovered same session) -> MUST NOT expire!
  const expiredSessions: string[] = [];
  await assert.rejects(
    () => buildCheckoutUrl(
      { id: "u-fence-2", email: "f2@example.test" },
      {
        planId: "starter",
        priceId: FAKE_PRICE_ID,
        siteUrl: FAKE_SITE_URL,
        getExistingCustomerId: async () => "cus_fenced_2",
        retrieveCustomer: async () => ({ id: "cus_fenced_2", deleted: false, metadata: { supabase_user_id: "u-fence-2" } }),
        listCustomerSubscriptions: async () => [],
        listOpenCheckoutSessions: async () => [],
        expireCheckoutSession: async (id) => { expiredSessions.push(id); },
        createCheckoutSession: async () => ({ id: "cs_recovered_by_other", url: "https://checkout.stripe.test/rec" } as never),
        checkoutStore: {
          beginAttempt: async () => ({ action: "acquired", ...baseLease }),
          extendLease: async () => ({ ok: true }),
          recordSession: async () => ({ ok: false, reason: "stale_lock_owner", safeToExpire: false }),
          transitionAttempt: async () => ({ ok: true }),
        },
      },
    ),
    ConcurrentCheckoutError,
  );
  assert.deepEqual(expiredSessions, [], "stale owner MUST NOT expire a session owned or being reconciled by another owner");

  // 4. Interruption AFTER Stripe with safeToExpire=true (attempt already abandoned/switched) -> expires orphan!
  const expiredOrphans: string[] = [];
  await assert.rejects(
    () => buildCheckoutUrl(
      { id: "u-fence-3", email: "f3@example.test" },
      {
        planId: "starter",
        priceId: FAKE_PRICE_ID,
        siteUrl: FAKE_SITE_URL,
        getExistingCustomerId: async () => "cus_fenced_3",
        retrieveCustomer: async () => ({ id: "cus_fenced_3", deleted: false, metadata: { supabase_user_id: "u-fence-3" } }),
        listCustomerSubscriptions: async () => [],
        listOpenCheckoutSessions: async () => [],
        expireCheckoutSession: async (id: string) => { expiredOrphans.push(id); },
        createCheckoutSession: async () => ({ id: "cs_abandoned_orphan", url: "https://checkout.stripe.test/orphan" } as never),
        checkoutStore: {
          beginAttempt: async () => ({ action: "acquired", ...baseLease }),
          extendLease: async () => ({ ok: true }),
          recordSession: async () => ({ ok: false, reason: "stale_lock_owner", safeToExpire: true }),
          transitionAttempt: async () => ({ ok: true }),
        },
      },
    ),
    ConcurrentCheckoutError,
  );
  assert.deepEqual(expiredOrphans, ["cs_abandoned_orphan"], "truly abandoned orphan session should be expired");

  // 5. Deterministic StripeInvalidRequestError -> transitions to 'failed'; indeterminate StripeConnectionError -> transitions to 'uncertain'
  const { default: Stripe } = await import("stripe");
  const transitions: string[] = [];
  const makeErrStore = () => ({
    beginAttempt: async () => ({ action: "acquired" as const, ...baseLease }),
    extendLease: async () => ({ ok: true }),
    recordSession: async () => ({ ok: true }),
    transitionAttempt: async ({ nextStatus }: { nextStatus: string }) => {
      transitions.push(nextStatus);
      return { ok: true };
    },
  });

  await assert.rejects(() =>
    buildCheckoutUrl(
      { id: "u-err-400", email: "e400@example.test" },
      {
        planId: "starter",
        priceId: FAKE_PRICE_ID,
        siteUrl: FAKE_SITE_URL,
        getExistingCustomerId: async () => "cus_err",
        retrieveCustomer: async () => ({ id: "cus_err", deleted: false, metadata: { supabase_user_id: "u-err-400" } }),
        listCustomerSubscriptions: async () => [],
        listOpenCheckoutSessions: async () => [],
        createCheckoutSession: async () => {
          throw new Stripe.errors.StripeInvalidRequestError({ message: "invalid price", type: "invalid_request_error" });
        },
        checkoutStore: makeErrStore(),
      },
    ),
  );

  await assert.rejects(() =>
    buildCheckoutUrl(
      { id: "u-err-504", email: "e504@example.test" },
      {
        planId: "starter",
        priceId: FAKE_PRICE_ID,
        siteUrl: FAKE_SITE_URL,
        getExistingCustomerId: async () => "cus_err",
        retrieveCustomer: async () => ({ id: "cus_err", deleted: false, metadata: { supabase_user_id: "u-err-504" } }),
        listCustomerSubscriptions: async () => [],
        listOpenCheckoutSessions: async () => [],
        createCheckoutSession: async () => {
          throw new Stripe.errors.StripeConnectionError({ message: "gateway timeout", type: "api_error" });
        },
        checkoutStore: makeErrStore(),
      },
    ),
  );
  assert.deepEqual(transitions, ["failed", "uncertain"]);
});





