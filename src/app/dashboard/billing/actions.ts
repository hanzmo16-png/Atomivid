"use server";

import { redirect } from "next/navigation";
import { cookies, headers } from "next/headers";
import type Stripe from "stripe";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { getStripe } from "@/lib/stripe/client";
import {
  buildCheckoutUrl,
  buildCustomerIdempotencyKey,
  buildPortalUrl,
  buildUserMetadataSearchQuery,
  type OpenCheckoutSessionSummary,
  type StripeCustomerSummary,
  type StripeSubscriptionSummary,
} from "@/lib/billing/checkout";
import { createSupabaseCheckoutStore } from "@/lib/billing/persistence";
import {
  ExistingSubscriptionError,
  NoSubscriptionError,
  SupabaseQueryError,
  classifyBillingError,
  logBillingError,
} from "@/lib/billing/checkout-error";
import { MissingEnvVarError } from "@/lib/env-errors";
import {
  PLAN_ORDER,
  getPlanPriceId,
  isPlanPurchasable,
  planPriceIdEnvVar,
  type PlanId,
} from "@/lib/billing/plans";
import { canStartNewCheckout } from "@/lib/billing/subscription";
import { syncStripeSubscription } from "@/lib/billing/webhook";
import { isInternalProductionOwner } from "@/lib/billing/internal-production";
import { ATTRIBUTION_COOKIE, VISITOR_COOKIE, decodeAttribution, recordMarketingEvent, utcDay } from "@/lib/marketing/events";

type StoredSubscriptionRecord = {
  status: string | null;
  stripe_customer_id: string | null;
};

const MAX_STRIPE_PAGES = 20;

async function getSiteUrl(): Promise<string> {
  // The Stripe test environment runs on a preview branch: send the customer back there, not to production.
  const branchUrl = process.env.VERCEL_ENV === "preview" ? process.env.VERCEL_BRANCH_URL?.trim() : undefined;
  if (branchUrl) return `https://${branchUrl}`;
  const envUrl = process.env.NEXT_PUBLIC_SITE_URL;
  if (envUrl) return envUrl;
  const origin = (await headers()).get("origin");
  return origin ?? "http://localhost:3000";
}

/**
 * El cliente de Supabase no lanza excepciones por errores de consulta —
 * devuelve { data, error } — así que sin esta comprobación explícita un
 * fallo aquí (p. ej. SUPABASE_SERVICE_ROLE_KEY inválida) se ignoraba en
 * silencio y el flujo seguía como si el usuario no tuviera cliente de
 * Stripe todavía, en vez de reportar el error real.
 */
async function getSubscriptionRecord(
  service: ReturnType<typeof createServiceClient>,
  userId: string,
): Promise<StoredSubscriptionRecord> {
  const { data, error } = await service
    .from("subscriptions")
    .select("status, stripe_customer_id")
    .eq("user_id", userId)
    .maybeSingle();

  if (error) {
    throw new SupabaseQueryError(error.code);
  }

  const row = data as StoredSubscriptionRecord | null;
  return {
    status: row?.status ?? null,
    stripe_customer_id: row?.stripe_customer_id ?? null,
  };
}

async function retrieveStripeCustomer(stripe: Stripe, customerId: string): Promise<StripeCustomerSummary | null> {
  try {
    const customer = await stripe.customers.retrieve(customerId);
    if ("deleted" in customer && customer.deleted) {
      return { id: customer.id, deleted: true, metadata: null };
    }
    return { id: customer.id, deleted: false, metadata: customer.metadata };
  } catch (err) {
    if (err instanceof Error && "code" in err && (err as { code?: string }).code === "resource_missing") {
      return null;
    }
    throw err;
  }
}

async function retrieveStripeCheckoutSession(
  stripe: Stripe,
  sessionId: string,
): Promise<OpenCheckoutSessionSummary | null> {
  try {
    const s = await stripe.checkout.sessions.retrieve(sessionId, { expand: ["line_items"] });
    return {
      id: s.id,
      status: s.status,
      mode: s.mode,
      url: s.url,
      client_reference_id: s.client_reference_id,
      priceId: s.line_items?.data?.[0]?.price?.id ?? null,
      created: s.created,
    };
  } catch (err) {
    if (err instanceof Error && "code" in err && (err as { code?: string }).code === "resource_missing") {
      return null;
    }
    throw err;
  }
}

async function searchAllCustomersByUserId(stripe: Stripe, userId: string): Promise<StripeCustomerSummary[]> {
  const results: StripeCustomerSummary[] = [];
  const query = buildUserMetadataSearchQuery(userId);
  let page: string | undefined;
  for (let i = 0; i < MAX_STRIPE_PAGES; i++) {
    const res = await stripe.customers.search({ query, limit: 100, ...(page ? { page } : {}) });
    for (const c of res.data) {
      results.push({ id: c.id, deleted: Boolean(c.deleted), metadata: c.metadata });
    }
    if (!res.has_more || !res.next_page) break;
    page = res.next_page;
  }
  return results;
}

async function searchAllSubscriptionsByUserId(stripe: Stripe, userId: string): Promise<StripeSubscriptionSummary[]> {
  const results: StripeSubscriptionSummary[] = [];
  const query = buildUserMetadataSearchQuery(userId);
  let page: string | undefined;
  for (let i = 0; i < MAX_STRIPE_PAGES; i++) {
    const res = await stripe.subscriptions.search({ query, limit: 100, ...(page ? { page } : {}) });
    results.push(...res.data);
    if (!res.has_more || !res.next_page) break;
    page = res.next_page;
  }
  return results;
}

async function listAllCustomerSubscriptions(stripe: Stripe, customerId: string): Promise<StripeSubscriptionSummary[]> {
  const results: StripeSubscriptionSummary[] = [];
  let startingAfter: string | undefined;
  for (let i = 0; i < MAX_STRIPE_PAGES; i++) {
    const res = await stripe.subscriptions.list({
      customer: customerId,
      status: "all",
      limit: 100,
      ...(startingAfter ? { starting_after: startingAfter } : {}),
    });
    results.push(...res.data);
    if (!res.has_more || res.data.length === 0) break;
    startingAfter = res.data[res.data.length - 1].id;
  }
  return results;
}

async function listAllOpenCheckoutSessions(stripe: Stripe, customerId: string): Promise<OpenCheckoutSessionSummary[]> {
  const results: OpenCheckoutSessionSummary[] = [];
  let startingAfter: string | undefined;
  for (let i = 0; i < MAX_STRIPE_PAGES; i++) {
    const res = await stripe.checkout.sessions.list({
      customer: customerId,
      status: "open",
      limit: 100,
      expand: ["data.line_items"],
      ...(startingAfter ? { starting_after: startingAfter } : {}),
    });
    for (const s of res.data) {
      results.push({
        id: s.id,
        status: s.status,
        mode: s.mode,
        url: s.url,
        client_reference_id: s.client_reference_id,
        priceId: s.line_items?.data?.[0]?.price?.id ?? null,
        created: s.created,
      });
    }
    if (!res.has_more || res.data.length === 0) break;
    startingAfter = res.data[res.data.length - 1].id;
  }
  return results;
}

export async function createCheckoutSession(planId: PlanId) {
  const supabase = await createClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError) {
    logBillingError("createCheckoutSession", authError);
    redirect(`/dashboard/billing?error=${encodeURIComponent("No se pudo verificar tu sesión. No iniciamos ningún cobro; intenta de nuevo en un momento.")}`);
  }

  if (!user) {
    redirect("/login");
  }
  // An internal owner must not accidentally purchase the retail subscription.
  if (isInternalProductionOwner(user)) redirect("/dashboard/billing");
  if (!PLAN_ORDER.includes(planId)) {
    redirect(`/dashboard/billing?error=${encodeURIComponent("El plan seleccionado no es válido. No iniciamos ningún cobro.")}`);
  }
  // Same gate as the page, enforced on the server: no checkout while this deployment cannot sell the plan.
  if (!isPlanPurchasable(planId)) redirect(`/dashboard/billing?error=${encodeURIComponent("Todavía no aceptamos pagos para este plan. No iniciamos ningún cobro.")}`);

  // Lectura rápida fail-closed + coordinación distribuida persistente vía RPC en PostgreSQL.
  const service = createServiceClient();
  let storedRecord: StoredSubscriptionRecord;
  try {
    storedRecord = await getSubscriptionRecord(service, user.id);
  } catch (err) {
    logBillingError("createCheckoutSession", err);
    redirect(`/dashboard/billing?error=${encodeURIComponent(classifyBillingError(err))}`);
  }

  if (!canStartNewCheckout(storedRecord.status)) {
    const blocked = new ExistingSubscriptionError(storedRecord.status ?? "unknown");
    logBillingError("createCheckoutSession", blocked);
    redirect(`/dashboard/billing?error=${encodeURIComponent(classifyBillingError(blocked))}`);
  }

  let checkoutUrl: string;
  try {
    // Se lee aquí dentro, no a nivel de módulo: si se lee arriba (como
    // antes), el valor queda capturado en el cierre del módulo la primera
    // vez que se carga — el mismo riesgo que ya se evitó deliberadamente
    // para STRIPE_SECRET_KEY en getStripe().
    const priceId = getPlanPriceId(planId);
    if (!priceId) {
      throw new MissingEnvVarError(planPriceIdEnvVar(planId));
    }

    const siteUrl = await getSiteUrl();
    const stripe = getStripe();

    checkoutUrl = await buildCheckoutUrl(user, {
      planId,
      checkoutStore: createSupabaseCheckoutStore(service),
      createCheckoutSession: (params, options) => stripe.checkout.sessions.create(params, options),
      getExistingCustomerId: async () => storedRecord.stripe_customer_id,
      retrieveCheckoutSession: (sessionId) => retrieveStripeCheckoutSession(stripe, sessionId),
      retrieveCustomer: (customerId) => retrieveStripeCustomer(stripe, customerId),
      searchCustomersByUserId: (userId) => searchAllCustomersByUserId(stripe, userId),
      searchSubscriptionsByUserId: (userId) => searchAllSubscriptionsByUserId(stripe, userId),
      createCustomer: async (userId, email) => {
        const customer = await stripe.customers.create(
          { email: email ?? undefined, metadata: { supabase_user_id: userId } },
          { idempotencyKey: buildCustomerIdempotencyKey(userId) },
        );
        return { id: customer.id, deleted: false, metadata: customer.metadata };
      },
      bindCustomerId: async (userId, customerId) => {
        await service.from("subscriptions").upsert(
          { user_id: userId, stripe_customer_id: customerId, status: "none", updated_at: new Date().toISOString() },
          { onConflict: "user_id", ignoreDuplicates: true },
        );
      },
      listCustomerSubscriptions: (customerId) => listAllCustomerSubscriptions(stripe, customerId),
      listOpenCheckoutSessions: (customerId) => listAllOpenCheckoutSessions(stripe, customerId),
      expireCheckoutSession: async (sessionId) => {
        await stripe.checkout.sessions.expire(sessionId);
      },
      syncSubscription: async (userId, subscription, customerId) => {
        await syncStripeSubscription(service, userId, subscription as Stripe.Subscription, customerId);
      },
      priceId,
      siteUrl,
    });
  } catch (err) {
    logBillingError("createCheckoutSession", err);
    redirect(`/dashboard/billing?error=${encodeURIComponent(classifyBillingError(err))}`);
  }

  // Counted once per account, plan and UTC day (a second click or a back-and-forth is not a new start).
  const store = await cookies();
  await recordMarketingEvent(service, {
    event: "checkout_started", dedupeKey: `checkout_started:${user.id}:${planId}:${utcDay(new Date())}`, userId: user.id,
    visitorId: store.get(VISITOR_COOKIE)?.value, attribution: decodeAttribution(store.get(ATTRIBUTION_COOKIE)?.value),
  });
  redirect(checkoutUrl);
}

export async function createPortalSession() {
  const supabase = await createClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError) {
    logBillingError("createPortalSession", authError);
    redirect(`/dashboard/billing?error=${encodeURIComponent("No se pudo verificar tu sesión. Intenta de nuevo en un momento.")}`);
  }

  if (!user) {
    redirect("/login");
  }

  if (isInternalProductionOwner(user)) {
    redirect("/dashboard/billing");
  }

  let portalUrl: string;
  try {
    const siteUrl = await getSiteUrl();
    const service = createServiceClient();
    const stripe = getStripe();

    portalUrl = await buildPortalUrl(user, {
      getExistingCustomerId: async (userId) => (await getSubscriptionRecord(service, userId)).stripe_customer_id,
      retrieveCustomer: (customerId) => retrieveStripeCustomer(stripe, customerId),
      searchCustomersByUserId: (userId) => searchAllCustomersByUserId(stripe, userId),
      searchSubscriptionsByUserId: (userId) => searchAllSubscriptionsByUserId(stripe, userId),
      listCustomerSubscriptions: (customerId) => listAllCustomerSubscriptions(stripe, customerId),
      syncSubscription: async (userId, subscription, customerId) => {
        await syncStripeSubscription(service, userId, subscription as Stripe.Subscription, customerId);
      },
      createPortalSession: (customerId, returnUrl) =>
        stripe.billingPortal.sessions.create({ customer: customerId, return_url: returnUrl }),
      siteUrl,
    });
  } catch (err) {
    if (err instanceof NoSubscriptionError) {
      redirect("/dashboard/billing?error=Todavía+no+tienes+una+suscripción");
    }
    logBillingError("createPortalSession", err);
    redirect(`/dashboard/billing?error=${encodeURIComponent(classifyBillingError(err))}`);
  }

  redirect(portalUrl);
}
