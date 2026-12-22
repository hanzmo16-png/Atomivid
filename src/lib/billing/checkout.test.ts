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

test("buildCheckoutUrl reconcilia Stripe vs Supabase por customerId y email y bloquea cobros duplicados", async () => {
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

  // 2. Cliente huérfano en Stripe por correo (sin fila en Supabase) con suscripción paused/incomplete: bloquea incluso si falla el sync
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
          findCustomersByEmail: async () => [{ id: "cus_orphan", metadata: { supabase_user_id: "user-reconcile" } }],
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

test("createCheckoutSession server action bloquea authError, estados no-terminales, error de Supabase, plan inválido y desfase Stripe→Supabase", async () => {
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
            }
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
    checkout: { sessions: { create: async () => { stripeCreateCalls++; return { url: "https://checkout.stripe.test/x" }; }, list: async () => ({ data: [] }), expire: async () => ({}) } },
    subscriptions: { list: async () => ({ data: [] }) },
    customers: { list: async () => ({ data: [] }) },
  };

  try {
    // 1. Auth error blocks safely
    g.__actionAuth = { data: { user: null }, error: { message: "auth down" } };
    assert.match(await captureRedirect("starter"), /No se te cobró nada/);
    assert.equal(stripeCreateCalls, 0);

    // 2. Invalid planId rejected before DB/Stripe
    g.__actionAuth = { data: { user: { id: "u-act", email: "act@example.test" } }, error: null };
    assert.match(await captureRedirect("enterprise_invalid"), /plan seleccionado no es válido/i);
    assert.equal(stripeCreateCalls, 0);

    // 3. Supabase error blocks safely without Stripe call
    g.__actionSubQuery = { data: null, error: { code: "08006", message: "db down" } };
    assert.match(await captureRedirect("starter"), /No se te cobró nada/);
    assert.equal(stripeCreateCalls, 0);

    // 4. Every non-terminal or unknown status blocks without Stripe call
    for (const status of ["active", "trialing", "past_due", "unpaid", "paused", "incomplete", "future_unknown"]) {
      g.__actionSubQuery = { data: { status, stripe_customer_id: "cus_1" }, error: null };
      const url = await captureRedirect("starter");
      assert.match(url, /No se te cobró nada/, status);
      assert.equal(stripeCreateCalls, 0, status);
    }

    // 5. Stripe-Supabase mismatch (local canceled, live Stripe active) blocks AND self-heals Supabase
    g.__actionSubQuery = { data: { status: "canceled", stripe_customer_id: "cus_drift" }, error: null };
    g.__actionStripe = {
      checkout: { sessions: { create: async () => { stripeCreateCalls++; return { url: "https://checkout.stripe.test/x" }; }, list: async () => ({ data: [] }), expire: async () => ({}) } },
      subscriptions: {
        list: async () => ({
          data: [{
            id: "sub_drift_live",
            status: "active",
            customer: "cus_drift",
            metadata: { supabase_user_id: "u-act" },
            items: { data: [{ current_period_end: 1800000000, price: { id: FAKE_PRICE_ID } }] },
            cancel_at_period_end: false,
          }],
        }),
      },
      customers: { list: async () => ({ data: [] }) },
    };
    const driftUrl = await captureRedirect("starter");
    assert.match(driftUrl, /Ya tienes una suscripción en curso/);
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


