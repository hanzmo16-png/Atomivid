"use server";

import { redirect } from "next/navigation";
import { cookies, headers } from "next/headers";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { getStripe } from "@/lib/stripe/client";
import { buildCheckoutUrl } from "@/lib/billing/checkout";
import { SupabaseQueryError, classifyBillingError, logBillingError } from "@/lib/billing/checkout-error";
import { MissingEnvVarError } from "@/lib/env-errors";
import { getPlanPriceId, isPlanPurchasable, planPriceIdEnvVar, type PlanId } from "@/lib/billing/plans";
import { isInternalProductionOwner } from "@/lib/billing/internal-production";
import { ATTRIBUTION_COOKIE, VISITOR_COOKIE, decodeAttribution, recordMarketingEvent, utcDay } from "@/lib/marketing/events";

/**
 * No es un error real — es una señal interna para salir del try/catch de
 * createPortalSession sin arriesgar que redirect() (que funciona lanzando
 * una excepción especial de Next.js) se ejecute DENTRO del try y termine
 * capturada por nuestro propio catch de abajo.
 */
class NoSubscriptionError extends Error {}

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
async function getExistingCustomerId(
  service: ReturnType<typeof createServiceClient>,
  userId: string,
): Promise<string | null> {
  const { data, error } = await service
    .from("subscriptions")
    .select("stripe_customer_id")
    .eq("user_id", userId)
    .maybeSingle();

  if (error) {
    throw new SupabaseQueryError(error.code);
  }

  return (data as { stripe_customer_id: string | null } | null)?.stripe_customer_id ?? null;
}

/** Estados de Stripe con una suscripción viva: no se abre otro Checkout. "incomplete" (primer pago fallido) sí puede reintentar. */
const LIVE_SUBSCRIPTION_STATUSES = new Set(["active", "trialing", "past_due", "unpaid"]);

async function getExistingSubscriptionStatus(
  service: ReturnType<typeof createServiceClient>,
  userId: string,
): Promise<string | null> {
  const { data, error } = await service
    .from("subscriptions")
    .select("status")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new SupabaseQueryError(error.code);
  return (data as { status: string | null } | null)?.status ?? null;
}

export async function createCheckoutSession(planId: PlanId) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login");
  }
  // An internal owner must not accidentally purchase the retail subscription.
  if (isInternalProductionOwner(user)) redirect("/dashboard/billing");
  // Same gate as the page, enforced on the server: no checkout while this deployment cannot sell the plan.
  if (!isPlanPurchasable(planId)) redirect(`/dashboard/billing?error=${encodeURIComponent("Todavía no aceptamos pagos para este plan. No se te cobró nada.")}`);

  // Una sola suscripción por cuenta: si ya hay una viva (o un pago en curso), un segundo Checkout crearía
  // un segundo cobro recurrente que el portal no muestra. Se gestiona desde «Administrar suscripción».
  let existingStatus: string | null;
  try {
    existingStatus = await getExistingSubscriptionStatus(createServiceClient(), user.id);
  } catch (err) {
    logBillingError("createCheckoutSession", err);
    redirect(`/dashboard/billing?error=${encodeURIComponent(classifyBillingError(err))}`);
  }
  if (existingStatus && LIVE_SUBSCRIPTION_STATUSES.has(existingStatus)) {
    redirect(`/dashboard/billing?error=${encodeURIComponent("Ya tienes una suscripción en curso. Para cambiar de plan usa «Administrar suscripción». No se te cobró nada.")}`);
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
    const service = createServiceClient();

    checkoutUrl = await buildCheckoutUrl(user, {
      createCheckoutSession: (params) => getStripe().checkout.sessions.create(params),
      getExistingCustomerId: (userId) => getExistingCustomerId(service, userId),
      priceId,
      siteUrl,
    });
  } catch (err) {
    logBillingError("createCheckoutSession", err);
    redirect(`/dashboard/billing?error=${encodeURIComponent(classifyBillingError(err))}`);
  }

  // Counted once per account, plan and UTC day (a second click or a back-and-forth is not a new start).
  const store = await cookies();
  await recordMarketingEvent(createServiceClient(), {
    event: "checkout_started", dedupeKey: `checkout_started:${user.id}:${planId}:${utcDay(new Date())}`, userId: user.id,
    visitorId: store.get(VISITOR_COOKIE)?.value, attribution: decodeAttribution(store.get(ATTRIBUTION_COOKIE)?.value),
  });
  redirect(checkoutUrl);
}

export async function createPortalSession() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login");
  }

  let portalUrl: string;
  try {
    const siteUrl = await getSiteUrl();
    const service = createServiceClient();
    const customerId = await getExistingCustomerId(service, user.id);

    if (!customerId) {
      throw new NoSubscriptionError();
    }

    const portalSession = await getStripe().billingPortal.sessions.create({
      customer: customerId,
      return_url: `${siteUrl}/dashboard/billing`,
    });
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
