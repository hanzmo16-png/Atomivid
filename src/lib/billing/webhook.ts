import { NextResponse } from "next/server";
import type Stripe from "stripe";
import type { createServiceClient } from "@/lib/supabase/service";
import { AccountOwnershipMismatchError, logBillingError, SupabaseQueryError } from "./checkout-error";
import { isSubscriptionActive } from "./subscription";
import { recordMarketingEvent } from "@/lib/marketing/events";

type ServiceClient = ReturnType<typeof createServiceClient>;

export type WebhookEventStore = {
  /** Returns false if this event.id was already durably processed. */
  claimEvent: (eventId: string, eventType: string) => Promise<boolean>;
  markEventProcessed?: (eventId: string) => Promise<void>;
  releaseEvent?: (eventId: string) => Promise<void>;
};

export type WebhookDependencies = {
  stripe: () => Pick<Stripe, "webhooks" | "subscriptions">;
  service: () => ServiceClient;
  webhookSecret: () => string | undefined;
  /** Opcional: almacén persistente de event.id cuando la migración SQL stripe_webhook_events esté activa. */
  eventStore?: WebhookEventStore;
};

const inFlightWebhookEvents = new Map<string, Promise<NextResponse>>();

function extractInvoiceSubscriptionId(invoice: Stripe.Invoice): string | null {
  const parentSub = invoice.parent?.subscription_details?.subscription;
  if (typeof parentSub === "string" && parentSub) return parentSub;
  if (parentSub && typeof parentSub === "object" && typeof parentSub.id === "string") return parentSub.id;
  const legacySub = (invoice as { subscription?: string | { id?: string } | null }).subscription;
  if (typeof legacySub === "string" && legacySub) return legacySub;
  if (legacySub && typeof legacySub === "object" && typeof legacySub.id === "string") return legacySub.id;
  return null;
}

function extractCurrentPeriodEnd(subscription: Stripe.Subscription): string | null {
  const itemEnd = subscription.items?.data?.[0]?.current_period_end;
  if (typeof itemEnd === "number" && Number.isFinite(itemEnd)) {
    return new Date(itemEnd * 1000).toISOString();
  }
  const rootEnd = (subscription as { current_period_end?: unknown }).current_period_end;
  if (typeof rootEnd === "number" && Number.isFinite(rootEnd)) {
    return new Date(rootEnd * 1000).toISOString();
  }
  return null;
}

function extractCustomerId(customer: string | { id: string } | null | undefined): string | null {
  if (typeof customer === "string" && customer) return customer;
  if (customer && typeof customer === "object" && typeof customer.id === "string" && customer.id) return customer.id;
  return null;
}

/**
 * Resuelve el user_id canónico y rechaza cualquier conflicto entre fuentes de identidad
 * para garantizar aislamiento absoluto entre cuentas.
 */
function resolveConsistentUserId(candidates: Array<string | null | undefined>): string | null {
  const unique = new Set<string>();
  for (const raw of candidates) {
    const trimmed = raw?.trim();
    if (trimmed) unique.add(trimmed);
  }
  if (unique.size === 0) return null;
  if (unique.size > 1) throw new AccountOwnershipMismatchError();
  return [...unique][0];
}

async function processStripeEvent(event: Stripe.Event, deps: WebhookDependencies): Promise<NextResponse> {
  if (deps.eventStore) {
    const claimed = await deps.eventStore.claimEvent(event.id, event.type);
    if (!claimed) {
      return NextResponse.json({ received: true, duplicate: true });
    }
  }

  try {
    const service = deps.service();

    switch (event.type) {
      case "checkout.session.completed": {
        const session = event.data.object;
        if (session.mode && session.mode !== "subscription") break;
        const subscriptionId =
          typeof session.subscription === "string"
            ? session.subscription
            : session.subscription?.id;
        const sessionCustomerId = extractCustomerId(session.customer);

        if (subscriptionId) {
          const subscription = await deps.stripe().subscriptions.retrieve(subscriptionId);
          const customerId = extractCustomerId(subscription.customer) ?? sessionCustomerId;
          const dbUserId = customerId ? await findUserIdByCustomerId(service, customerId) : null;
          const userId = resolveConsistentUserId([
            session.client_reference_id,
            session.metadata?.supabase_user_id,
            subscription.metadata?.supabase_user_id,
            dbUserId,
          ]);
          if (userId) {
            await syncStripeSubscription(service, userId, subscription, customerId ?? undefined);
          }
        }
        break;
      }

      case "customer.subscription.created":
      case "customer.subscription.updated":
      case "customer.subscription.deleted": {
        const subscription = event.data.object;
        const eventCustomerId = extractCustomerId(subscription.customer);
        const eventMetaUserId = subscription.metadata?.supabase_user_id?.trim() || null;
        const dbUserId = eventCustomerId ? await findUserIdByCustomerId(service, eventCustomerId) : null;
        const preResolvedUserId = resolveConsistentUserId([eventMetaUserId, dbUserId]);

        if (preResolvedUserId) {
          // Delivery order is not guaranteed. Replaying an old "active" snapshot must
          // not restore access after cancellation. Read current state before saving.
          const current = await deps.stripe().subscriptions.retrieve(subscription.id);
          const canonicalCustomerId = extractCustomerId(current.customer) ?? eventCustomerId;
          const userId = resolveConsistentUserId([
            preResolvedUserId,
            current.metadata?.supabase_user_id,
          ]);
          if (userId) {
            await syncStripeSubscription(service, userId, current, canonicalCustomerId ?? undefined);
          }
        }
        break;
      }

      case "invoice.payment_failed":
      case "invoice.paid": {
        const invoice = event.data.object;
        const subscriptionId = extractInvoiceSubscriptionId(invoice);
        const invoiceCustomerId = extractCustomerId(invoice.customer);

        if (subscriptionId) {
          const current = await deps.stripe().subscriptions.retrieve(subscriptionId);
          const customerId = extractCustomerId(current.customer) ?? invoiceCustomerId;
          const dbUserId = customerId ? await findUserIdByCustomerId(service, customerId) : null;
          const userId = resolveConsistentUserId([
            current.metadata?.supabase_user_id,
            dbUserId,
          ]);
          if (userId) {
            await syncStripeSubscription(service, userId, current, customerId ?? undefined);
          }
        }
        break;
      }

      default:
        break;
    }

    if (deps.eventStore?.markEventProcessed) {
      await deps.eventStore.markEventProcessed(event.id);
    }
    return NextResponse.json({ received: true });
  } catch (error) {
    if (error instanceof AccountOwnershipMismatchError) {
      logBillingError("stripe webhook", error);
      // Conflicto de propiedad: no escribir datos cruzados ni entrar en bucle infinito de 500.
      return NextResponse.json({ received: true, ignored: "ownership_mismatch" });
    }
    if (deps.eventStore?.releaseEvent) {
      try {
        await deps.eventStore.releaseEvent(event.id);
      } catch {
        // Best-effort release so Stripe's retry can re-claim the event.
      }
    }
    logBillingError("stripe webhook", error);
    // Supabase returns errors as values. Never acknowledge an unpersisted event:
    // Stripe can redeliver a non-2xx response without asking the customer to pay again.
    return NextResponse.json({ error: "No se pudo actualizar la suscripción" }, { status: 500 });
  }
}

export async function handleStripeWebhook(request: Request, deps: WebhookDependencies) {
  const signature = request.headers.get("stripe-signature");
  const webhookSecret = deps.webhookSecret()?.trim();

  if (!signature || !webhookSecret) {
    return NextResponse.json({ error: "Webhook no configurado" }, { status: 400 });
  }

  const body = await request.text();

  let event: Stripe.Event;
  try {
    event = await deps.stripe().webhooks.constructEventAsync(body, signature, webhookSecret);
  } catch {
    return NextResponse.json({ error: "Firma inválida" }, { status: 400 });
  }

  const existing = inFlightWebhookEvents.get(event.id);
  if (existing) {
    return existing;
  }

  const work = processStripeEvent(event, deps).finally(() => {
    if (inFlightWebhookEvents.get(event.id) === work) {
      inFlightWebhookEvents.delete(event.id);
    }
  });
  inFlightWebhookEvents.set(event.id, work);
  return work;
}

async function findUserIdByCustomerId(
  service: ServiceClient,
  customerId: string,
): Promise<string | null> {
  const { data, error } = await service
    .from("subscriptions")
    .select("user_id")
    .eq("stripe_customer_id", customerId)
    .maybeSingle();

  if (error) throw new SupabaseQueryError(error.code);
  return (data as { user_id?: string } | null)?.user_id ?? null;
}

export async function syncStripeSubscription(
  service: ServiceClient,
  userId: string,
  subscription: Stripe.Subscription,
  customerId?: string,
) {
  const terminal = subscription.status === "canceled" || subscription.status === "incomplete_expired";

  if (!terminal && !isSubscriptionActive(subscription.status)) {
    // A delayed/stale non-active event (incomplete, past_due, unpaid, paused) from an older
    // subscription must never degrade an active replacement subscription already persisted for the user.
    const { data: existing, error: readError } = await service
      .from("subscriptions")
      .select("status, stripe_subscription_id")
      .eq("user_id", userId)
      .maybeSingle();
    if (readError) throw new SupabaseQueryError(readError.code);
    const currentRow = existing as { status?: string | null; stripe_subscription_id?: string | null } | null;
    if (
      currentRow &&
      isSubscriptionActive(currentRow.status) &&
      currentRow.stripe_subscription_id &&
      currentRow.stripe_subscription_id !== subscription.id
    ) {
      return;
    }
  }

  const item = subscription.items?.data?.[0];
  const currentPeriodEnd = extractCurrentPeriodEnd(subscription);
  const resolvedCustomerId =
    customerId ??
    (typeof subscription.customer === "string"
      ? subscription.customer
      : subscription.customer.id);

  const row = {
    user_id: userId,
    stripe_customer_id: resolvedCustomerId,
    stripe_subscription_id: subscription.id,
    status: subscription.status,
    price_id: item?.price?.id ?? null,
    current_period_end: currentPeriodEnd,
    cancel_at_period_end: Boolean(subscription.cancel_at_period_end),
    updated_at: new Date().toISOString(),
  };
  // A delayed cancellation for a previous subscription must not cancel its
  // replacement. Match both identities atomically for terminal states.
  const { error } = terminal
    ? await service.from("subscriptions").update(row).eq("user_id", userId).eq("stripe_subscription_id", subscription.id)
    : await service.from("subscriptions").upsert(row, { onConflict: "user_id" });
  if (error) throw new SupabaseQueryError(error.code);
  // Measured only after the subscription is persisted, once per subscription; never fails the webhook.
  if (subscription.status === "active") {
    await recordMarketingEvent(service, { event: "payment_confirmed", dedupeKey: `payment_confirmed:${subscription.id}`, userId });
  }
}
