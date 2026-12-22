import type Stripe from "stripe";
import {
  CheckoutUrlMissingError,
  ConcurrentCheckoutError,
  ExistingSubscriptionError,
} from "./checkout-error";
import { canStartNewCheckout } from "./subscription";

/**
 * Lógica de creación de la Checkout Session, separada de la Server Action
 * (que solo puede vivir en actions.ts) para poder probarla con un Stripe y
 * un lookup de cliente simulados, sin red ni credenciales reales — mismo
 * patrón de inyección de dependencias ya usado en este proyecto para
 * selectIfOwned/seed-request.
 */
export type CreateCheckoutSessionFn = Stripe["checkout"]["sessions"]["create"];

export type StripeSubscriptionSummary = Pick<
  Stripe.Subscription,
  "id" | "status" | "customer" | "metadata" | "items" | "cancel_at_period_end"
>;

export type StripeCustomerSummary = {
  id: string;
  metadata?: Record<string, string> | null;
};

export type OpenCheckoutSessionSummary = {
  id: string;
  status?: string | null;
  mode?: string | null;
  url?: string | null;
  client_reference_id?: string | null;
  priceId?: string | null;
};

export type BuildCheckoutDeps = {
  createCheckoutSession: CreateCheckoutSessionFn;
  getExistingCustomerId: (userId: string) => Promise<string | null>;
  priceId: string;
  siteUrl: string;
  /** Reconciliación contra Stripe antes de crear un nuevo Checkout (evita cobros duplicados por desfase de webhook). */
  listCustomerSubscriptions?: (customerId: string) => Promise<StripeSubscriptionSummary[]>;
  findCustomersByEmail?: (email: string) => Promise<StripeCustomerSummary[]>;
  listOpenCheckoutSessions?: (customerId: string) => Promise<OpenCheckoutSessionSummary[]>;
  expireCheckoutSession?: (sessionId: string) => Promise<void>;
  syncSubscription?: (userId: string, subscription: StripeSubscriptionSummary, customerId: string) => Promise<void>;
  /** Reloj inyectable para pruebas deterministas de idempotencia. */
  now?: () => number;
};

const IDEMPOTENCY_WINDOW_MS = 120_000;

/**
 * Clave de idempotencia determinista por cuenta, plan, cliente y ventana corta (2 min):
 * absorbe dobles clics y reintentos de red en Stripe sin bloquear un reintento legítimo posterior.
 */
export function buildCheckoutIdempotencyKey(input: {
  userId: string;
  priceId: string;
  customerId: string | null;
  nowMs: number;
}): string {
  const bucket = Math.floor(input.nowMs / IDEMPOTENCY_WINDOW_MS);
  const customerPart = input.customerId ?? "new";
  return `checkout:${input.userId}:${input.priceId}:${customerPart}:${bucket}`.slice(0, 255);
}

const inFlightCheckouts = new Map<string, { priceId: string; promise: Promise<string> }>();

async function safeSync(
  deps: BuildCheckoutDeps,
  userId: string,
  subscription: StripeSubscriptionSummary,
  customerId: string,
): Promise<void> {
  if (!deps.syncSubscription) return;
  try {
    await deps.syncSubscription(userId, subscription, customerId);
  } catch {
    // La sincronización es autorreparación best-effort: nunca debe suprimir el bloqueo del cobro duplicado.
  }
}

async function reconcileExistingStripeState(
  user: { id: string; email?: string | null },
  existingCustomerId: string | null,
  deps: BuildCheckoutDeps,
): Promise<string | null> {
  let resolvedCustomerId = existingCustomerId;

  if (resolvedCustomerId && deps.listCustomerSubscriptions) {
    const subs = await deps.listCustomerSubscriptions(resolvedCustomerId);
    const blocking = subs.find((sub) => !canStartNewCheckout(sub.status));
    if (blocking) {
      await safeSync(deps, user.id, blocking, resolvedCustomerId);
      throw new ExistingSubscriptionError(blocking.status);
    }
    return resolvedCustomerId;
  }

  if (!resolvedCustomerId && user.email && deps.findCustomersByEmail && deps.listCustomerSubscriptions) {
    const customers = await deps.findCustomersByEmail(user.email);
    for (const customer of customers) {
      const subs = await deps.listCustomerSubscriptions(customer.id);
      const ownedByUser =
        customer.metadata?.supabase_user_id === user.id ||
        subs.some((sub) => sub.metadata?.supabase_user_id === user.id);

      const blocking = subs.find((sub) => !canStartNewCheckout(sub.status));
      if (blocking) {
        if (ownedByUser) {
          await safeSync(deps, user.id, blocking, customer.id);
        }
        throw new ExistingSubscriptionError(blocking.status);
      }

      if (ownedByUser && !resolvedCustomerId) {
        resolvedCustomerId = customer.id;
      }
    }
  }

  return resolvedCustomerId;
}

async function reuseOrExpireOpenSessions(
  userId: string,
  customerId: string | null,
  deps: BuildCheckoutDeps,
): Promise<string | null> {
  if (!customerId || !deps.listOpenCheckoutSessions) return null;
  const openSessions = await deps.listOpenCheckoutSessions(customerId);
  const ownedOpen = openSessions.filter(
    (s) =>
      s.status === "open" &&
      s.mode === "subscription" &&
      (!s.client_reference_id || s.client_reference_id === userId),
  );

  let reusableUrl: string | null = null;
  for (const open of ownedOpen) {
    if (!reusableUrl && open.priceId === deps.priceId && open.url) {
      reusableUrl = open.url;
      continue;
    }
    if (deps.expireCheckoutSession) {
      await deps.expireCheckoutSession(open.id);
    }
  }
  return reusableUrl;
}

async function createCheckoutUrlInternal(
  user: { id: string; email?: string | null },
  deps: BuildCheckoutDeps,
): Promise<string> {
  const storedCustomerId = await deps.getExistingCustomerId(user.id);
  const customerId = await reconcileExistingStripeState(user, storedCustomerId, deps);
  const reusableUrl = await reuseOrExpireOpenSessions(user.id, customerId, deps);
  if (reusableUrl) return reusableUrl;

  const idempotencyKey = buildCheckoutIdempotencyKey({
    userId: user.id,
    priceId: deps.priceId,
    customerId,
    nowMs: (deps.now ?? Date.now)(),
  });

  const session = await deps.createCheckoutSession(
    {
      mode: "subscription",
      line_items: [{ price: deps.priceId, quantity: 1 }],
      client_reference_id: user.id,
      customer: customerId ?? undefined,
      customer_email: customerId ? undefined : (user.email ?? undefined),
      subscription_data: {
        metadata: { supabase_user_id: user.id },
      },
      success_url: `${deps.siteUrl}/dashboard/billing?checkout=success`,
      cancel_url: `${deps.siteUrl}/dashboard/billing?checkout=canceled`,
    },
    { idempotencyKey },
  );

  if (!session.url) {
    throw new CheckoutUrlMissingError();
  }
  return session.url;
}

export async function buildCheckoutUrl(
  user: { id: string; email?: string | null },
  deps: BuildCheckoutDeps,
): Promise<string> {
  const existing = inFlightCheckouts.get(user.id);
  if (existing) {
    if (existing.priceId === deps.priceId) {
      return existing.promise;
    }
    throw new ConcurrentCheckoutError();
  }

  const promise = createCheckoutUrlInternal(user, deps).finally(() => {
    const current = inFlightCheckouts.get(user.id);
    if (current?.promise === promise) {
      inFlightCheckouts.delete(user.id);
    }
  });
  inFlightCheckouts.set(user.id, { priceId: deps.priceId, promise });
  return promise;
}
