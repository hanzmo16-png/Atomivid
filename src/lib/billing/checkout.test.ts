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
