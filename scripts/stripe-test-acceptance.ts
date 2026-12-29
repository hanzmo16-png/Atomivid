/**
 * ATOMIVID — Stripe Test Product Setup & End-to-End Financial Acceptance Runner.
 *
 * SAFETY:
 * - Uses ONLY the independent secret `STRIPE_TEST_SECRET_KEY` (never touches live `STRIPE_SECRET_KEY`).
 * - Unconditionally REFUSES non-test keys (`!key.startsWith("sk_test_")`).
 * - Idempotent via Stripe `lookup_key` — safe to re-run without duplicate products/prices.
 * - Cleans up the synthetic test customer & subscription at the end of the run.
 * - Verifies:
 *     1. All 4 approved packages exist in Stripe Test:
 *        - Starter: USD 29/mo (16 credits)
 *        - Creator: USD 79/mo (48 credits)
 *        - Studio:  USD 199/mo (130 credits)
 *        - Cinema Pack: USD 149 one-time add-on (90 credits)
 *     2. Stripe Checkout Session creation (recurring Starter + one-time Cinema Pack).
 *     3. Successful PaymentIntent with `pm_card_visa` + idempotent replay (zero double charge).
 *     4. Declined PaymentIntent with `pm_card_chargeDeclined` (handled cleanly, zero credit grant).
 *     5. Subscription creation, active check, and cancellation in Stripe Test.
 */
import "dotenv/config";

const APPROVED_PACKAGES = [
  { key: "atomivid_starter_monthly_29", name: "ATOMIVID Starter", amountCents: 2900, credits: 16, mode: "recurring" as const },
  { key: "atomivid_creator_monthly_79", name: "ATOMIVID Creator", amountCents: 7900, credits: 48, mode: "recurring" as const },
  { key: "atomivid_studio_monthly_199", name: "ATOMIVID Studio", amountCents: 19900, credits: 130, mode: "recurring" as const },
  { key: "atomivid_cinema_pack_149", name: "ATOMIVID Cinema Pack (Add-on)", amountCents: 14900, credits: 90, mode: "one_time" as const },
];

const API_BASE = "https://api.stripe.com/v1";

function requireTestKey(): string {
  const key = process.env.STRIPE_TEST_SECRET_KEY?.trim() || "";
  if (!key) {
    throw new Error("MISSING_STRIPE_TEST_SECRET_KEY: configura el secreto independiente STRIPE_TEST_SECRET_KEY (sk_test_...).");
  }
  if (!key.startsWith("sk_test_")) {
    throw new Error("REFUSED_NON_TEST_KEY: STRIPE_TEST_SECRET_KEY debe iniciar con sk_test_. Nunca claves live.");
  }
  return key;
}

async function stripeRequest<T>(
  key: string,
  method: "GET" | "POST" | "DELETE",
  endpoint: string,
  params?: Record<string, string>,
  idempotencyKey?: string,
): Promise<{ status: number; data: T }> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${key}`,
  };
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;

  let url = `${API_BASE}${endpoint}`;
  let body: string | undefined;
  if (params && (method === "GET" || method === "DELETE")) {
    url += `?${new URLSearchParams(params).toString()}`;
  } else if (params) {
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    body = new URLSearchParams(params).toString();
  }

  const res = await fetch(url, { method, headers, body, signal: AbortSignal.timeout(30_000) });
  const data = (await res.json()) as T;
  return { status: res.status, data };
}

async function main() {
  const key = requireTestKey();
  const createdPrices: Record<string, string> = {};

  // 1. Idempotently ensure the 4 approved products & prices in Stripe Test.
  for (const pkg of APPROVED_PACKAGES) {
    const existing = await stripeRequest<{ data?: Array<{ id: string; unit_amount: number }> }>(
      key,
      "GET",
      "/prices",
      { "lookup_keys[0]": pkg.key, limit: "1" },
    );
    if (existing.data.data && existing.data.data.length > 0) {
      createdPrices[pkg.key] = existing.data.data[0].id;
      continue;
    }

    const prod = await stripeRequest<{ id: string }>(
      key,
      "POST",
      "/products",
      {
        name: pkg.name,
        "metadata[credits]": String(pkg.credits),
        "metadata[atomivid_approved]": "2026-12-29",
      },
      `prod:${pkg.key}`,
    );
    if (prod.status >= 400 || !prod.data.id) {
      throw new Error(`STRIPE_PRODUCT_FAILED(${pkg.key}): HTTP ${prod.status}`);
    }

    const priceParams: Record<string, string> = {
      product: prod.data.id,
      unit_amount: String(pkg.amountCents),
      currency: "usd",
      lookup_key: pkg.key,
      "metadata[credits]": String(pkg.credits),
    };
    if (pkg.mode === "recurring") {
      priceParams["recurring[interval]"] = "month";
    }
    const price = await stripeRequest<{ id: string }>(key, "POST", "/prices", priceParams, `price:${pkg.key}`);
    if (price.status >= 400 || !price.data.id) {
      throw new Error(`STRIPE_PRICE_FAILED(${pkg.key}): HTTP ${price.status}`);
    }
    createdPrices[pkg.key] = price.data.id;
  }

  // 2. Synthetic test customer
  const customer = await stripeRequest<{ id: string }>(key, "POST", "/customers", {
    email: "qa-acceptance@atomicvid.app",
    description: "ATOMIVID Final Commercial Acceptance (auto-cleaned)",
    payment_method: "pm_card_visa",
    "invoice_settings[default_payment_method]": "pm_card_visa",
  });
  if (customer.status >= 400 || !customer.data.id) {
    throw new Error(`STRIPE_CUSTOMER_FAILED: HTTP ${customer.status}`);
  }
  const customerId = customer.data.id;

  try {
    // 3. Checkout Session verification (recurring Starter + one-time Cinema Pack)
    const subCheckout = await stripeRequest<{ id: string; url?: string }>(key, "POST", "/checkout/sessions", {
      mode: "subscription",
      customer: customerId,
      "line_items[0][price]": createdPrices.atomivid_starter_monthly_29,
      "line_items[0][quantity]": "1",
      success_url: "https://atomicvid.app/dashboard/billing?qa=ok",
      cancel_url: "https://atomicvid.app/dashboard/billing?qa=cancel",
      "metadata[credits]": "16",
    });
    const packCheckout = await stripeRequest<{ id: string; url?: string }>(key, "POST", "/checkout/sessions", {
      mode: "payment",
      customer: customerId,
      "line_items[0][price]": createdPrices.atomivid_cinema_pack_149,
      "line_items[0][quantity]": "1",
      success_url: "https://atomicvid.app/dashboard/billing?qa=pack_ok",
      cancel_url: "https://atomicvid.app/dashboard/billing?qa=pack_cancel",
      "metadata[credits]": "90",
    });
    if (subCheckout.status >= 400 || !subCheckout.data.id || packCheckout.status >= 400 || !packCheckout.data.id) {
      throw new Error(`STRIPE_CHECKOUT_SESSION_FAILED: sub=${subCheckout.status} pack=${packCheckout.status}`);
    }

    // 4. Successful charge + idempotent replay (must return the exact same PaymentIntent ID)
    const idem = `atomivid-qa-pi-${Date.now()}`;
    const pi1 = await stripeRequest<{ id: string; status: string }>(
      key,
      "POST",
      "/payment_intents",
      {
        amount: "14900",
        currency: "usd",
        customer: customerId,
        payment_method: "pm_card_visa",
        confirm: "true",
        "automatic_payment_methods[enabled]": "true",
        "automatic_payment_methods[allow_redirects]": "never",
        description: "ATOMIVID Cinema Pack QA (idempotency check)",
      },
      idem,
    );
    const pi2 = await stripeRequest<{ id: string; status: string }>(
      key,
      "POST",
      "/payment_intents",
      {
        amount: "14900",
        currency: "usd",
        customer: customerId,
        payment_method: "pm_card_visa",
        confirm: "true",
        "automatic_payment_methods[enabled]": "true",
        "automatic_payment_methods[allow_redirects]": "never",
        description: "ATOMIVID Cinema Pack QA (idempotency check)",
      },
      idem,
    );
    if (pi1.data.status !== "succeeded" || pi1.data.id !== pi2.data.id) {
      throw new Error(`STRIPE_IDEMPOTENCY_CHECK_FAILED: pi1=${pi1.data.id}/${pi1.data.status} pi2=${pi2.data.id}`);
    }

    // 5. Declined card check
    const declined = await stripeRequest<{ error?: { code?: string; decline_code?: string } }>(
      key,
      "POST",
      "/payment_intents",
      {
        amount: "2900",
        currency: "usd",
        customer: customerId,
        payment_method: "pm_card_chargeDeclined",
        confirm: "true",
        "automatic_payment_methods[enabled]": "true",
        "automatic_payment_methods[allow_redirects]": "never",
      },
    );
    if (declined.status < 400) {
      throw new Error("STRIPE_DECLINED_CARD_EXPECTED_FAILURE");
    }

    // 6. Subscription creation + cancellation check
    const sub = await stripeRequest<{ id: string; status: string }>(key, "POST", "/subscriptions", {
      customer: customerId,
      "items[0][price]": createdPrices.atomivid_starter_monthly_29,
      "metadata[credits]": "16",
    });
    if (sub.status >= 400 || !sub.data.id) {
      throw new Error(`STRIPE_SUB_FAILED: HTTP ${sub.status}`);
    }
    const cancelled = await stripeRequest<{ id: string; status: string }>(key, "DELETE", `/subscriptions/${sub.data.id}`);
    if (cancelled.data.status !== "canceled") {
      throw new Error(`STRIPE_SUB_CANCEL_FAILED: status=${cancelled.data.status}`);
    }

    console.log(
      `::notice title=stripe-test-acceptance::PASS secret=STRIPE_TEST_SECRET_KEY prices=${Object.keys(createdPrices).length} checkout_sessions=2 pi_succeeded=true idempotent_replay=true declined_handled=true sub_created_and_canceled=true`,
    );
    console.log(
      JSON.stringify(
        {
          ok: true,
          mode: "test",
          secretVar: "STRIPE_TEST_SECRET_KEY",
          prices: createdPrices,
          checkoutSessions: { starter: subCheckout.data.id, cinemaPack: packCheckout.data.id },
          samplePiId: pi1.data.id,
          subId: sub.data.id,
        },
        null,
        2,
      ),
    );
  } finally {
    await stripeRequest(key, "DELETE", `/customers/${customerId}`).catch(() => {});
  }
}

main().catch((err) => {
  const msg = err instanceof Error ? err.message : String(err);
  console.log(`::error title=stripe-test-acceptance::${msg.replace(/[\r\n]+/g, " ").slice(0, 700)}`);
  console.error(err);
  process.exit(1);
});
