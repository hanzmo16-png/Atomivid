"use server";

import { redirect } from "next/navigation";
import { cookies, headers } from "next/headers";
import type Stripe from "stripe";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { getStripe } from "@/lib/stripe/client";
import { buildCheckoutUrl } from "@/lib/billing/checkout";
import {
  CheckoutUrlMissingError,
  ExistingSubscriptionError,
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

/**
 * No es un error real — es una señal interna para salir del try/catch de
 * createPortalSession sin arriesgar que redirect() (que funciona lanzando
 * una excepción especial de Next.js) se ejecute DENTRO del try y termine
 * capturada por nuestro propio catch de abajo.
 */
class NoSubscriptionError extends Error {}

type StoredSubscriptionRecord = {
  status: string | null;
  stripe_customer_id: string | null;
};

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

export async function createCheckoutSession(planId: PlanId) {
  const supabase = await createClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError) {
    logBillingError("createCheckoutSession", authError);
    redirect(`/dashboard/billing?error=${encodeURIComponent("No se pudo verificar tu sesión. No se te cobró nada; intenta de nuevo en un momento.")}`);
  }

  if (!user) {
    redirect("/login");
  }
  // An internal owner must not accidentally purchase the retail subscription.
  if (isInternalProductionOwner(user)) redirect("/dashboard/billing");
  if (!PLAN_ORDER.includes(planId)) {
    redirect(`/dashboard/billing?error=${encodeURIComponent("El plan seleccionado no es válido. No se te cobró nada.")}`);
  }
  // Same gate as the page, enforced on the server: no checkout while this deployment cannot sell the plan.
  if (!isPlanPurchasable(planId)) redirect(`/dashboard/billing?error=${encodeURIComponent("Todavía no aceptamos pagos para este plan. No se te cobró nada.")}`);

  // Una sola lectura a Supabase (evita ventana TOCTOU entre estado y customer_id) + verificación fail-closed.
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
      createCheckoutSession: (params, options) => stripe.checkout.sessions.create(params, options),
      getExistingCustomerId: async () => storedRecord.stripe_customer_id,
      listCustomerSubscriptions: async (customerId) => {
        const list = await stripe.subscriptions.list({ customer: customerId, status: "all", limit: 10 });
        return list.data;
      },
      findCustomersByEmail: async (email) => {
        const list = await stripe.customers.list({ email, limit: 10 });
        return list.data.map((c) => ({ id: c.id, metadata: c.metadata }));
      },
      listOpenCheckoutSessions: async (customerId) => {
        const list = await stripe.checkout.sessions.list({
          customer: customerId,
          status: "open",
          limit: 10,
          expand: ["data.line_items"],
        });
        return list.data.map((s) => ({
          id: s.id,
          status: s.status,
          mode: s.mode,
          url: s.url,
          client_reference_id: s.client_reference_id,
          priceId: s.line_items?.data?.[0]?.price?.id ?? null,
        }));
      },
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
    const { stripe_customer_id: customerId } = await getSubscriptionRecord(service, user.id);

    if (!customerId) {
      throw new NoSubscriptionError();
    }

    const portalSession = await getStripe().billingPortal.sessions.create({
      customer: customerId,
      return_url: `${siteUrl}/dashboard/billing`,
    });
    if (!portalSession.url) {
      throw new CheckoutUrlMissingError();
    }
    portalUrl = portalSession.url;
  } catch (err) {
    if (err instanceof NoSubscriptionError) {
      redirect("/dashboard/billing?error=Todavía+no+tienes+una+suscripción");
    }
    logBillingError("createPortalSession", err);
    redirect(`/dashboard/billing?error=${encodeURIComponent(classifyBillingError(err))}`);
  }

  redirect(portalUrl);
}
