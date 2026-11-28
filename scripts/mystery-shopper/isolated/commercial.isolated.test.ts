/**
 * checkout-test + subscription-mutation — pruebas AISLADAS (orden t988u punto C, #320).
 * Código real de la app (buildCheckoutUrl, handleStripeWebhook) contra:
 *  - stripe-mock (contrato OpenAPI oficial de Stripe, 127.0.0.1) con el SDK real y una clave sk_test ficticia;
 *  - PostgREST + PostgreSQL locales con las migraciones reales (subscriptions, marketing_events) y usuarios reales de GoTrue local.
 * Sin claves reales, sin clientes, sin dinero, sin ledger ni reservas.
 * Nota de alcance: stripe-mock no guarda estado; el ciclo de vida de la suscripción se simula de forma local
 * partiendo del objeto devuelto por stripe-mock. Esto NO es el modo test de los servidores de Stripe.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import Stripe from "stripe";
import { createClient } from "@supabase/supabase-js";
import { buildCheckoutUrl } from "../../../src/lib/billing/checkout";
import { handleStripeWebhook } from "../../../src/lib/billing/webhook";
import { adminCreateConfirmedUser, isolatedAuthEnv, signLocalJwt } from "./gotrue";
import { recordEvidence } from "./evidence";

const env = isolatedAuthEnv();
const rest = process.env.ISOLATED_REST_URL, mock = process.env.ISOLATED_STRIPE_MOCK;
const required = process.env.CI === "true" || process.env.ISOLATED_REQUIRED === "1";
const skip = (!env || !rest || !mock) && !required ? "entorno aislado comercial no iniciado" : false;
for (const u of [rest, mock]) if (u && !["127.0.0.1", "localhost"].includes(new URL(u).hostname)) throw new Error("ISOLATED_MUST_BE_LOCAL");

const WHSEC = `whsec_isolated_${randomUUID().replace(/-/g, "")}`;
function stripeLocal() { const m = new URL(mock!); return new Stripe("sk_test_123", { host: m.hostname, port: Number(m.port), protocol: "http", maxNetworkRetries: 0 }); }
function service() { return createClient(rest!.replace(/\/$/, "").replace(/\/rest\/v1$/, ""), signLocalJwt(env!.secret, { role: "service_role" }), { auth: { persistSession: false }, db: { schema: "public" }, global: { fetch: (i, init) => fetch(String(i).replace("/rest/v1/", "/"), init) } }) as never; }
const asUser = (sub: string) => createClient(rest!, signLocalJwt(env!.secret, { role: "authenticated", sub }), { auth: { persistSession: false }, global: { fetch: (i, init) => fetch(String(i).replace("/rest/v1/", "/"), init) } });

/** Estado de Stripe simulado localmente (forma real tomada de stripe-mock). */
class LocalSubscriptions {
  private state = new Map<string, Stripe.Subscription>();
  constructor(private real: Stripe) {}
  async seed(id: string, over: Partial<Stripe.Subscription>) { const base = await this.real.subscriptions.retrieve(id); this.state.set(id, { ...base, id, ...over } as Stripe.Subscription); return this.state.get(id)!; }
  set(id: string, over: Partial<Stripe.Subscription>) { this.state.set(id, { ...this.state.get(id)!, ...over }); return this.state.get(id)!; }
  async retrieve(id: string) { const s = this.state.get(id); if (!s) throw new Error("NO_SUCH_SUBSCRIPTION"); return s; }
}
async function deliver(real: Stripe, subs: LocalSubscriptions, type: string, object: unknown, secret = WHSEC) {
  const payload = JSON.stringify({ id: `evt_${randomUUID()}`, object: "event", type, data: { object }, api_version: "2025-01-01", created: Math.floor(Date.now() / 1000) });
  const header = await real.webhooks.generateTestHeaderStringAsync({ payload, secret });
  const req = new Request("http://127.0.0.1/api/stripe/webhook", { method: "POST", body: payload, headers: { "stripe-signature": header } });
  return handleStripeWebhook(req, { stripe: () => ({ webhooks: real.webhooks, subscriptions: subs } as never), service, webhookSecret: () => WHSEC });
}
const row = async (userId: string) => { const { data, error } = await (service() as ReturnType<typeof createClient>).from("subscriptions").select("*").eq("user_id", userId).maybeSingle(); assert.equal(error, null); return data as Record<string, unknown> | null; };

test("checkout-test: la sesión de Checkout real (modo suscripción) se crea contra el contrato de Stripe, sin cargos", { skip }, async () => {
  const real = stripeLocal();
  const user = await adminCreateConfirmedUser(env!, `qa-${randomUUID()}@isolated.local`, `Iso-${randomUUID()}`);
  const sent: Stripe.Checkout.SessionCreateParams[] = [];
  const url = await buildCheckoutUrl({ id: user.id, email: "buyer@isolated.local" }, {
    createCheckoutSession: ((p: Stripe.Checkout.SessionCreateParams) => { sent.push(p); return real.checkout.sessions.create(p); }) as never,
    getExistingCustomerId: async id => ((await row(id))?.stripe_customer_id as string | undefined) ?? null,
    priceId: "price_isolated", siteUrl: "http://127.0.0.1:3100",
  });
  assert.match(url, /^https:\/\//, "stripe-mock acepta los parámetros (validación OpenAPI) y devuelve la URL de pago");
  assert.equal(sent[0].mode, "subscription");
  assert.equal(sent[0].client_reference_id, user.id);
  assert.equal(sent[0].subscription_data?.metadata?.supabase_user_id, user.id);
  assert.equal(sent[0].customer, undefined); assert.equal(sent[0].customer_email, "buyer@isolated.local");
  assert.equal(sent[0].success_url, "http://127.0.0.1:3100/dashboard/billing?checkout=success");
  // Parámetro inválido → el contrato lo rechaza (la prueba no es un eco).
  await assert.rejects(real.checkout.sessions.create({ mode: "nope" as never, line_items: [{ price: "p", quantity: 1 }], success_url: "http://x" }));
  assert.equal(await row(user.id), null, "crear la sesión no escribe suscripción");
  await recordEvidence("checkout-test", { stripeContract: "stripe-mock 0.206.0", mode: "subscription", sessionUrlReturned: true, invalidParamsRejected: true, noRowBeforePayment: true, liveKeys: false });
});

test("subscription-mutation: alta, cancelación al final del periodo, baja, réplica tardía y reemplazo (aislado)", { skip }, async () => {
  const real = stripeLocal(), subs = new LocalSubscriptions(real);
  const user = await adminCreateConfirmedUser(env!, `qa-${randomUUID()}@isolated.local`, `Iso-${randomUUID()}`);
  const other = await adminCreateConfirmedUser(env!, `qa-${randomUUID()}@isolated.local`, `Iso-${randomUUID()}`);
  const cus = `cus_iso_${randomUUID().slice(0, 8)}`, sub1 = `sub_iso_${randomUUID().slice(0, 8)}`, sub2 = `sub_iso_${randomUUID().slice(0, 8)}`;
  const active = await subs.seed(sub1, { status: "active", customer: cus, cancel_at_period_end: false, metadata: { supabase_user_id: user.id } });

  const bad = await deliver(real, subs, "checkout.session.completed", { id: "cs_x", object: "checkout.session", client_reference_id: user.id, subscription: sub1, customer: cus }, "whsec_wrong");
  assert.equal(bad.status, 400); assert.equal(await row(user.id), null, "firma inválida no escribe");

  let r = await deliver(real, subs, "checkout.session.completed", { id: "cs_1", object: "checkout.session", client_reference_id: user.id, subscription: sub1, customer: cus });
  assert.equal(r.status, 200);
  let s = await row(user.id); assert.equal(s?.status, "active"); assert.equal(s?.stripe_subscription_id, sub1); assert.equal(s?.stripe_customer_id, cus);
  r = await deliver(real, subs, "customer.subscription.updated", active); assert.equal(r.status, 200);
  const paid = await (service() as ReturnType<typeof createClient>).from("marketing_events").select("event").eq("dedupe_key", `payment_confirmed:${sub1}`);
  assert.equal(paid.error, null); assert.equal(paid.data?.length, 1, "payment_confirmed una sola vez aunque se repita");

  const pending = subs.set(sub1, { cancel_at_period_end: true });
  r = await deliver(real, subs, "customer.subscription.updated", pending); assert.equal(r.status, 200);
  s = await row(user.id); assert.equal(s?.status, "active"); assert.equal(s?.cancel_at_period_end, true);

  subs.set(sub1, { status: "canceled" });
  r = await deliver(real, subs, "customer.subscription.deleted", { ...pending, status: "canceled" }); assert.equal(r.status, 200);
  assert.equal((await row(user.id))?.status, "canceled");
  r = await deliver(real, subs, "customer.subscription.updated", active); assert.equal(r.status, 200);
  assert.equal((await row(user.id))?.status, "canceled", "réplica tardía de 'active' no restaura el acceso");

  await subs.seed(sub2, { status: "active", customer: cus, cancel_at_period_end: false, metadata: { supabase_user_id: user.id } });
  r = await deliver(real, subs, "checkout.session.completed", { id: "cs_2", object: "checkout.session", client_reference_id: user.id, subscription: sub2, customer: cus });
  assert.equal((await row(user.id))?.stripe_subscription_id, sub2);
  r = await deliver(real, subs, "customer.subscription.deleted", { ...pending, status: "canceled" }); assert.equal(r.status, 200);
  s = await row(user.id); assert.equal(s?.status, "active"); assert.equal(s?.stripe_subscription_id, sub2, "baja tardía de la anterior no cancela la nueva");

  const own = await asUser(user.id).from("subscriptions").select("user_id"); assert.equal(own.data?.length, 1);
  const foreign = await asUser(other.id).from("subscriptions").select("user_id"); assert.equal(foreign.data?.length, 0, "RLS: nadie ve la suscripción ajena");
  const mk = await asUser(user.id).from("marketing_events").select("id"); assert.ok(mk.error || mk.data?.length === 0, "marketing_events no es legible por usuarios");

  await recordEvidence("subscription-mutation", { invalidSignatureRejected: true, activated: true, paymentConfirmedOnce: true, cancelAtPeriodEnd: true, canceled: true,
    lateActiveReplayIgnored: true, replacementSurvivesLateCancel: true, rlsOwnOnly: true, stripeState: "local-simulated-from-stripe-mock", liveKeys: false });
});
