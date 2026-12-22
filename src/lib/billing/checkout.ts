import type Stripe from "stripe";
import {
  AccountOwnershipMismatchError,
  CheckoutUrlMissingError,
  ConcurrentCheckoutError,
  ExistingSubscriptionError,
  NoSubscriptionError,
} from "./checkout-error";
import { canStartNewCheckout } from "./subscription";

/**
 * Lógica de creación de la Checkout Session y recuperación del Portal, separada de la
 * Server Action (que solo puede vivir en actions.ts) para poder probarla con Stripe y
 * Supabase simulados, sin red ni credenciales reales — mismo patrón de inyección de
 * dependencias ya usado en este proyecto para selectIfOwned/seed-request.
 */
export type CreateCheckoutSessionFn = Stripe["checkout"]["sessions"]["create"];

export type StripeSubscriptionSummary = Pick<
  Stripe.Subscription,
  "id" | "status" | "customer" | "metadata" | "items" | "cancel_at_period_end"
> & { created?: number };

export type StripeCustomerSummary = {
  id: string;
  deleted?: boolean;
  metadata?: Record<string, string> | null;
};

export type OpenCheckoutSessionSummary = {
  id: string;
  status?: string | null;
  mode?: string | null;
  url?: string | null;
  client_reference_id?: string | null;
  priceId?: string | null;
  created?: number;
};

export type BuildCheckoutDeps = {
  createCheckoutSession: CreateCheckoutSessionFn;
  getExistingCustomerId: (userId: string) => Promise<string | null>;
  priceId: string;
  siteUrl: string;
  /** Verificación de propiedad del Stripe Customer guardado en Supabase. */
  retrieveCustomer?: (customerId: string) => Promise<StripeCustomerSummary | null>;
  /** Búsqueda canónica por UUID (metadata['supabase_user_id']) — nunca por email. */
  searchCustomersByUserId?: (userId: string) => Promise<StripeCustomerSummary[]>;
  searchSubscriptionsByUserId?: (userId: string) => Promise<StripeSubscriptionSummary[]>;
  /** Crea un Stripe Customer canónico etiquetado con metadata.supabase_user_id (idempotente). */
  createCustomer?: (userId: string, email: string | null | undefined) => Promise<StripeCustomerSummary>;
  /** Vincula stripe_customer_id en Supabase solo si aún no existe fila (best-effort, nunca pisa un estado vivo). */
  bindCustomerId?: (userId: string, customerId: string) => Promise<void>;
  /** Reconciliación paginada de suscripciones y sesiones abiertas en Stripe. */
  listCustomerSubscriptions?: (customerId: string) => Promise<StripeSubscriptionSummary[]>;
  listOpenCheckoutSessions?: (customerId: string) => Promise<OpenCheckoutSessionSummary[]>;
  expireCheckoutSession?: (sessionId: string) => Promise<void>;
  syncSubscription?: (userId: string, subscription: StripeSubscriptionSummary, customerId: string) => Promise<void>;
  /** Reloj inyectable para pruebas deterministas de idempotencia. */
  now?: () => number;
};

export type BuildPortalDeps = {
  getExistingCustomerId: (userId: string) => Promise<string | null>;
  retrieveCustomer?: (customerId: string) => Promise<StripeCustomerSummary | null>;
  searchCustomersByUserId?: (userId: string) => Promise<StripeCustomerSummary[]>;
  searchSubscriptionsByUserId?: (userId: string) => Promise<StripeSubscriptionSummary[]>;
  listCustomerSubscriptions?: (customerId: string) => Promise<StripeSubscriptionSummary[]>;
  syncSubscription?: (userId: string, subscription: StripeSubscriptionSummary, customerId: string) => Promise<void>;
  createPortalSession: (customerId: string, returnUrl: string) => Promise<{ url: string | null }>;
  siteUrl: string;
};

const IDEMPOTENCY_WINDOW_MS = 120_000;

export function escapeStripeSearchValue(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

export function buildUserMetadataSearchQuery(userId: string): string {
  return `metadata['supabase_user_id']:'${escapeStripeSearchValue(userId)}'`;
}

export function isOwnedByOtherUser(metadata: Record<string, string> | null | undefined, userId: string): boolean {
  const owner = metadata?.supabase_user_id?.trim();
  return Boolean(owner && owner !== userId);
}

export function isExplicitlyOwnedByUser(metadata: Record<string, string> | null | undefined, userId: string): boolean {
  return metadata?.supabase_user_id?.trim() === userId;
}

function subscriptionCustomerId(sub: StripeSubscriptionSummary): string | null {
  if (typeof sub.customer === "string" && sub.customer) return sub.customer;
  if (sub.customer && typeof sub.customer === "object" && typeof sub.customer.id === "string") {
    return sub.customer.id;
  }
  return null;
}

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

export function buildCustomerIdempotencyKey(userId: string): string {
  return `atomivid:customer:${userId}`.slice(0, 255);
}

const inFlightCheckouts = new Map<string, { priceId: string; promise: Promise<string> }>();

async function safeSync(
  syncSubscription: BuildCheckoutDeps["syncSubscription"],
  userId: string,
  subscription: StripeSubscriptionSummary,
  customerId: string,
): Promise<void> {
  if (!syncSubscription) return;
  try {
    await syncSubscription(userId, subscription, customerId);
  } catch {
    // La sincronización es autorreparación best-effort: nunca debe suprimir el bloqueo del cobro duplicado.
  }
}

async function safeBindCustomer(
  bindCustomerId: BuildCheckoutDeps["bindCustomerId"],
  userId: string,
  customerId: string,
): Promise<void> {
  if (!bindCustomerId) return;
  try {
    await bindCustomerId(userId, customerId);
  } catch {
    // Persistencia best-effort de stripe_customer_id: nunca debe romper un checkout válido.
  }
}

function sortOpenSessionsDeterministically(sessions: OpenCheckoutSessionSummary[]): OpenCheckoutSessionSummary[] {
  return [...sessions].sort((a, b) => {
    const ca = typeof a.created === "number" ? a.created : Number.MAX_SAFE_INTEGER;
    const cb = typeof b.created === "number" ? b.created : Number.MAX_SAFE_INTEGER;
    if (ca !== cb) return ca - cb;
    return a.id.localeCompare(b.id);
  });
}

type ResolvedStripeIdentity = {
  canonicalCustomerId: string | null;
  allCustomerIds: string[];
  blockingSubscription: { subscription: StripeSubscriptionSummary; customerId: string } | null;
};

/**
 * Resuelve la identidad canónica en Stripe exclusivamente por el UUID del usuario
 * (stripe_customer_id verificado en BD + metadata['supabase_user_id'] en Stripe).
 * Jamás vincula clientes ni suscripciones por coincidencia de correo electrónico.
 */
async function resolveCanonicalStripeIdentity(
  userId: string,
  storedCustomerId: string | null,
  deps: Pick<
    BuildCheckoutDeps,
    "retrieveCustomer" | "searchCustomersByUserId" | "searchSubscriptionsByUserId" | "listCustomerSubscriptions"
  >,
): Promise<ResolvedStripeIdentity> {
  let verifiedStoredCustomerId: string | null = storedCustomerId;

  if (verifiedStoredCustomerId && deps.retrieveCustomer) {
    const stored = await deps.retrieveCustomer(verifiedStoredCustomerId);
    if (!stored || stored.deleted) {
      verifiedStoredCustomerId = null;
    } else if (isOwnedByOtherUser(stored.metadata, userId)) {
      throw new AccountOwnershipMismatchError();
    }
  }

  const customerIdSet = new Set<string>();
  if (verifiedStoredCustomerId) customerIdSet.add(verifiedStoredCustomerId);

  const subscriptionsById = new Map<string, { subscription: StripeSubscriptionSummary; customerId: string }>();

  if (deps.searchCustomersByUserId) {
    const foundCustomers = await deps.searchCustomersByUserId(userId);
    for (const c of foundCustomers) {
      if (!c.deleted && isExplicitlyOwnedByUser(c.metadata, userId)) {
        customerIdSet.add(c.id);
      }
    }
  }

  if (deps.searchSubscriptionsByUserId) {
    const foundSubs = await deps.searchSubscriptionsByUserId(userId);
    for (const sub of foundSubs) {
      if (!isExplicitlyOwnedByUser(sub.metadata, userId)) continue;
      const cid = subscriptionCustomerId(sub);
      if (cid) {
        customerIdSet.add(cid);
        subscriptionsById.set(sub.id, { subscription: sub, customerId: cid });
      }
    }
  }

  if (deps.listCustomerSubscriptions) {
    for (const cid of customerIdSet) {
      const subs = await deps.listCustomerSubscriptions(cid);
      for (const sub of subs) {
        if (isOwnedByOtherUser(sub.metadata, userId)) {
          throw new AccountOwnershipMismatchError();
        }
        subscriptionsById.set(sub.id, { subscription: sub, customerId: cid });
      }
    }
  }

  const allSubs = [...subscriptionsById.values()].sort((a, b) => (b.subscription.created ?? 0) - (a.subscription.created ?? 0));
  const blockingSubscription = allSubs.find((entry) => !canStartNewCheckout(entry.subscription.status)) ?? null;

  const allCustomerIds = [...customerIdSet];
  const canonicalCustomerId =
    verifiedStoredCustomerId ??
    blockingSubscription?.customerId ??
    allSubs[0]?.customerId ??
    allCustomerIds[0] ??
    null;

  return { canonicalCustomerId, allCustomerIds, blockingSubscription };
}

async function collectOwnedOpenSessions(
  userId: string,
  customerIds: string[],
  deps: Pick<BuildCheckoutDeps, "listOpenCheckoutSessions">,
): Promise<OpenCheckoutSessionSummary[]> {
  if (!deps.listOpenCheckoutSessions || customerIds.length === 0) return [];
  const byId = new Map<string, OpenCheckoutSessionSummary>();
  for (const cid of customerIds) {
    const sessions = await deps.listOpenCheckoutSessions(cid);
    for (const s of sessions) {
      if (
        s.status === "open" &&
        s.mode === "subscription" &&
        (!s.client_reference_id || s.client_reference_id === userId)
      ) {
        byId.set(s.id, s);
      }
    }
  }
  return sortOpenSessionsDeterministically([...byId.values()]);
}

async function reuseOrExpireOpenSessions(
  userId: string,
  customerIds: string[],
  deps: BuildCheckoutDeps,
): Promise<string | null> {
  const ownedOpen = await collectOwnedOpenSessions(userId, customerIds, deps);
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

async function convergePostCreateOpenSessions(
  userId: string,
  customerIds: string[],
  createdSessionId: string | undefined,
  createdUrl: string,
  deps: BuildCheckoutDeps,
): Promise<string> {
  if (!createdSessionId || !deps.listOpenCheckoutSessions || !deps.expireCheckoutSession || customerIds.length === 0) {
    return createdUrl;
  }
  const ownedOpen = await collectOwnedOpenSessions(userId, customerIds, deps);
  if (ownedOpen.length <= 1) return createdUrl;

  // Orden total determinista (created ASC, id ASC): todas las instancias serverless
  // convergen en la misma sesión ganadora sin expirar mutuamente sus sesiones.
  const winner = ownedOpen[0];
  for (const loser of ownedOpen.slice(1)) {
    await deps.expireCheckoutSession(loser.id);
  }
  if (winner.id === createdSessionId) return createdUrl;
  if (winner.priceId === deps.priceId && winner.url) return winner.url;
  throw new ConcurrentCheckoutError();
}

async function createCheckoutUrlInternal(
  user: { id: string; email?: string | null },
  deps: BuildCheckoutDeps,
): Promise<string> {
  const storedCustomerId = await deps.getExistingCustomerId(user.id);
  const identity = await resolveCanonicalStripeIdentity(user.id, storedCustomerId, deps);

  if (identity.blockingSubscription) {
    await safeSync(
      deps.syncSubscription,
      user.id,
      identity.blockingSubscription.subscription,
      identity.blockingSubscription.customerId,
    );
    throw new ExistingSubscriptionError(identity.blockingSubscription.subscription.status);
  }

  let customerId = identity.canonicalCustomerId;
  const allCustomerIds = [...identity.allCustomerIds];

  // Garantiza un Stripe Customer canónico etiquetado por UUID antes de crear Checkout,
  // incluso para cuentas nuevas: permite recuperar sesiones open tras timeouts > 2 min.
  if (!customerId && deps.createCustomer) {
    const created = await deps.createCustomer(user.id, user.email);
    if (isOwnedByOtherUser(created.metadata, user.id)) {
      throw new AccountOwnershipMismatchError();
    }
    customerId = created.id;
    allCustomerIds.push(created.id);
    await safeBindCustomer(deps.bindCustomerId, user.id, created.id);
  }

  const reusableUrl = await reuseOrExpireOpenSessions(user.id, allCustomerIds, deps);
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

  return convergePostCreateOpenSessions(user.id, allCustomerIds, session.id, session.url, deps);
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

/**
 * Abre el Stripe Billing Portal verificando propiedad canónica por UUID.
 * Si falta stripe_customer_id en Supabase (p. ej. retraso de webhook), recupera
 * únicamente el cliente perteneciente al UUID canónico del usuario — nunca por email.
 */
export async function buildPortalUrl(
  user: { id: string },
  deps: BuildPortalDeps,
): Promise<string> {
  const storedCustomerId = await deps.getExistingCustomerId(user.id);
  const identity = await resolveCanonicalStripeIdentity(user.id, storedCustomerId, deps);

  if (identity.blockingSubscription) {
    await safeSync(
      deps.syncSubscription,
      user.id,
      identity.blockingSubscription.subscription,
      identity.blockingSubscription.customerId,
    );
  }

  const customerId = identity.canonicalCustomerId;
  if (!customerId) {
    throw new NoSubscriptionError();
  }

  const portalSession = await deps.createPortalSession(customerId, `${deps.siteUrl}/dashboard/billing`);
  if (!portalSession.url) {
    throw new CheckoutUrlMissingError();
  }
  return portalSession.url;
}
