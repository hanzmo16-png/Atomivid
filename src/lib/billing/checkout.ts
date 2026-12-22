import Stripe from "stripe";
import { MissingEnvVarError } from "@/lib/env-errors";
import type { PlanId } from "./plans";
import type { CheckoutAttemptLease, CheckoutPersistenceStore } from "./persistence";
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
 * Supabase/PostgreSQL reales o simulados, sin red ni credenciales reales.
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
  planId?: PlanId;
  /** Coordinación persistente en PostgreSQL (lock distribuido, fencing tokens e idempotencia estable). */
  checkoutStore?: CheckoutPersistenceStore;
  leaseSeconds?: number;
  /** Consulta directa de una Checkout Session persistida para validar su estado real en Stripe. */
  retrieveCheckoutSession?: (sessionId: string) => Promise<OpenCheckoutSessionSummary | null>;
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
  /** Reloj inyectable para pruebas deterministas de idempotencia (solo cuando no hay checkoutStore). */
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
const MAX_ATTEMPT_LOOPS = 3;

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
 * Clave de idempotencia determinista por cuenta, plan, cliente y ventana corta (2 min).
 * Usada como respaldo cuando no hay checkoutStore; con checkoutStore la clave estable
 * persistida vive en public.billing_checkout_attempts.idempotency_key durante toda la operación.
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

function isDeterministicPreAcceptanceError(error: unknown): boolean {
  if (
    error instanceof MissingEnvVarError ||
    error instanceof Stripe.errors.StripeAuthenticationError ||
    error instanceof Stripe.errors.StripeInvalidRequestError ||
    error instanceof AccountOwnershipMismatchError
  ) {
    return true;
  }
  if (error instanceof Error && "type" in error) {
    const stripeType = (error as { type?: unknown }).type;
    return stripeType === "StripeAuthenticationError" || stripeType === "StripeInvalidRequestError";
  }
  return false;
}

function errorCodeOf(error: unknown): string {
  if (error instanceof Stripe.errors.StripeError) return error.code ?? error.type ?? error.name;
  if (error instanceof Error) {
    const maybeCode = (error as { code?: unknown }).code;
    const maybeType = (error as { type?: unknown }).type;
    if (typeof maybeCode === "string" && maybeCode) return maybeCode;
    if (typeof maybeType === "string" && maybeType) return maybeType;
    return error.name;
  }
  return "unknown_error";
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
): Promise<{ id: string; url: string } | null> {
  const ownedOpen = await collectOwnedOpenSessions(userId, customerIds, deps);
  let reusable: { id: string; url: string } | null = null;
  for (const open of ownedOpen) {
    if (!reusable && open.priceId === deps.priceId && open.url) {
      reusable = { id: open.id, url: open.url };
      continue;
    }
    if (deps.expireCheckoutSession) {
      await deps.expireCheckoutSession(open.id);
    }
  }
  return reusable;
}

async function convergePostCreateOpenSessions(
  userId: string,
  customerIds: string[],
  createdSessionId: string | undefined,
  createdUrl: string,
  deps: BuildCheckoutDeps,
): Promise<{ id: string | undefined; url: string }> {
  if (!createdSessionId || !deps.listOpenCheckoutSessions || !deps.expireCheckoutSession || customerIds.length === 0) {
    return { id: createdSessionId, url: createdUrl };
  }
  const ownedOpen = await collectOwnedOpenSessions(userId, customerIds, deps);
  if (ownedOpen.length <= 1) return { id: createdSessionId, url: createdUrl };

  const winner = ownedOpen[0];
  for (const loser of ownedOpen.slice(1)) {
    await deps.expireCheckoutSession(loser.id);
  }
  if (winner.id === createdSessionId) return { id: createdSessionId, url: createdUrl };
  if (winner.priceId === deps.priceId && winner.url) return { id: winner.id, url: winner.url };
  throw new ConcurrentCheckoutError();
}

async function safeExpireSession(
  expireCheckoutSession: BuildCheckoutDeps["expireCheckoutSession"],
  sessionId: string | null,
): Promise<void> {
  if (!expireCheckoutSession || !sessionId) return;
  try {
    await expireCheckoutSession(sessionId);
  } catch (err) {
    // Si Stripe indica que ya expiró, es idempotente; cualquier otro fallo se propaga.
    const msg = err instanceof Error ? err.message.toLowerCase() : "";
    if (msg.includes("expired") || msg.includes("already")) return;
    throw err;
  }
}

async function executeFencedStripeCheckout(
  user: { id: string; email?: string | null },
  lease: CheckoutAttemptLease,
  deps: BuildCheckoutDeps,
  store: CheckoutPersistenceStore,
  preResolvedIdentity?: ResolvedStripeIdentity,
): Promise<string> {
  const leaseSeconds = deps.leaseSeconds ?? 30;
  const storedCustomerId = lease.stripeCustomerId ?? (await deps.getExistingCustomerId(user.id));
  const identity =
    preResolvedIdentity ?? (await resolveCanonicalStripeIdentity(user.id, storedCustomerId, deps));

  if (identity.blockingSubscription) {
    await safeSync(
      deps.syncSubscription,
      user.id,
      identity.blockingSubscription.subscription,
      identity.blockingSubscription.customerId,
    );
    await store.transitionAttempt({
      attemptId: lease.attemptId,
      userId: user.id,
      lockToken: lease.lockToken,
      fenceVersion: lease.fenceVersion,
      nextStatus: "completed",
      stripeCustomerId: identity.blockingSubscription.customerId,
    });
    throw new ExistingSubscriptionError(identity.blockingSubscription.subscription.status);
  }

  let customerId = identity.canonicalCustomerId;
  const allCustomerIds = [...identity.allCustomerIds];

  if (!customerId && deps.createCustomer) {
    const created = await deps.createCustomer(user.id, user.email);
    if (isOwnedByOtherUser(created.metadata, user.id)) {
      throw new AccountOwnershipMismatchError();
    }
    customerId = created.id;
    allCustomerIds.push(created.id);
    await safeBindCustomer(deps.bindCustomerId, user.id, created.id);
  }

  const reusable = await reuseOrExpireOpenSessions(user.id, allCustomerIds, deps);
  if (reusable) {
    const rec = await store.recordSession({
      attemptId: lease.attemptId,
      userId: user.id,
      lockToken: lease.lockToken,
      fenceVersion: lease.fenceVersion,
      stripeCustomerId: customerId,
      stripeSessionId: reusable.id,
      checkoutUrl: reusable.url,
    });
    if (!rec.ok) throw new ConcurrentCheckoutError();
    return reusable.url;
  }

  // Cercado previo a la llamada de pago: renueva el lease y aborta si otro propietario ya tomó el control.
  const renewed = await store.extendLease({
    attemptId: lease.attemptId,
    userId: user.id,
    lockToken: lease.lockToken,
    fenceVersion: lease.fenceVersion,
    leaseSeconds,
    stripeCustomerId: customerId,
  });
  if (!renewed.ok) {
    throw new ConcurrentCheckoutError();
  }

  let session: { id?: string; url?: string | null };
  try {
    session = await deps.createCheckoutSession(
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
      { idempotencyKey: lease.idempotencyKey },
    );
  } catch (err) {
    const nextStatus = isDeterministicPreAcceptanceError(err) ? "failed" : "uncertain";
    try {
      await store.transitionAttempt({
        attemptId: lease.attemptId,
        userId: user.id,
        lockToken: lease.lockToken,
        fenceVersion: lease.fenceVersion,
        nextStatus,
        errorCode: errorCodeOf(err),
        stripeCustomerId: customerId,
      });
    } catch {
      // Si el cercado ya caducó o Supabase falla, el intento expirará hacia 'uncertain' automáticamente.
    }
    throw err;
  }

  if (!session.url || !session.id) {
    try {
      await store.transitionAttempt({
        attemptId: lease.attemptId,
        userId: user.id,
        lockToken: lease.lockToken,
        fenceVersion: lease.fenceVersion,
        nextStatus: "uncertain",
        errorCode: "checkout_url_missing",
        stripeCustomerId: customerId,
      });
    } catch {
      // Best-effort transition; lease expiry also enforces reconciliation.
    }
    throw new CheckoutUrlMissingError();
  }

  // Cercado posterior a Stripe: si el lease expiró durante una llamada lenta a Stripe y otro propietario
  // avanzó fence_version, rechaza registrar la sesión obsoleta. Jamás expira una sesión que pueda estar
  // siendo recuperada o utilizada por el propietario vigente (solo si PostgreSQL confirma safeToExpire).
  const recorded = await store.recordSession({
    attemptId: lease.attemptId,
    userId: user.id,
    lockToken: lease.lockToken,
    fenceVersion: lease.fenceVersion,
    stripeCustomerId: customerId,
    stripeSessionId: session.id,
    checkoutUrl: session.url,
  });
  if (!recorded.ok) {
    if (recorded.safeToExpire === true) {
      try {
        await safeExpireSession(deps.expireCheckoutSession, session.id);
      } catch {
        // El propietario vigente reconciliará sesiones abiertas en Stripe.
      }
    }
    throw new ConcurrentCheckoutError();
  }

  return session.url;
}

async function createCheckoutUrlWithStore(
  user: { id: string; email?: string | null },
  deps: BuildCheckoutDeps,
  store: CheckoutPersistenceStore,
): Promise<string> {
  const planId: PlanId = deps.planId ?? "starter";
  const leaseSeconds = deps.leaseSeconds ?? 30;

  for (let round = 0; round < MAX_ATTEMPT_LOOPS; round++) {
    const begin = await store.beginAttempt({
      userId: user.id,
      planId,
      priceId: deps.priceId,
      leaseSeconds,
    });

    if (begin.action === "blocked_existing_subscription") {
      throw new ExistingSubscriptionError(begin.subscriptionStatus);
    }

    if (begin.action === "busy") {
      throw new ConcurrentCheckoutError();
    }

    if (begin.action === "reuse_session") {
      if (begin.stripeSessionId && deps.retrieveCheckoutSession) {
        let liveSession: OpenCheckoutSessionSummary | null;
        try {
          liveSession = await deps.retrieveCheckoutSession(begin.stripeSessionId);
        } catch (err) {
          try {
            await store.transitionAttempt({
              attemptId: begin.attemptId,
              userId: user.id,
              lockToken: begin.lockToken,
              fenceVersion: begin.fenceVersion,
              nextStatus: "uncertain",
              errorCode: errorCodeOf(err),
            });
          } catch {
            // Lease expiry also recovers cleanly.
          }
          throw err;
        }
        if (liveSession?.status === "open" && liveSession.url) {
          const released = await store.transitionAttempt({
            attemptId: begin.attemptId,
            userId: user.id,
            lockToken: begin.lockToken,
            fenceVersion: begin.fenceVersion,
            nextStatus: "session_created",
          });
          if (!released.ok) throw new ConcurrentCheckoutError();
          return liveSession.url;
        }
        if (liveSession?.status === "complete") {
          const identity = await resolveCanonicalStripeIdentity(user.id, begin.stripeCustomerId, deps);
          if (identity.blockingSubscription) {
            await safeSync(
              deps.syncSubscription,
              user.id,
              identity.blockingSubscription.subscription,
              identity.blockingSubscription.customerId,
            );
          }
          await store.transitionAttempt({
            attemptId: begin.attemptId,
            userId: user.id,
            lockToken: begin.lockToken,
            fenceVersion: begin.fenceVersion,
            nextStatus: "completed",
            stripeCustomerId: identity.canonicalCustomerId,
          });
          throw new ExistingSubscriptionError(identity.blockingSubscription?.subscription.status ?? "active");
        }
        // Sesión expirada en Stripe -> cerrar intento anterior y adquirir uno nuevo en la siguiente vuelta.
        const expiredRes = await store.transitionAttempt({
          attemptId: begin.attemptId,
          userId: user.id,
          lockToken: begin.lockToken,
          fenceVersion: begin.fenceVersion,
          nextStatus: "expired",
          errorCode: "stripe_session_expired",
        });
        if (!expiredRes.ok) throw new ConcurrentCheckoutError();
        continue;
      }

      if (begin.checkoutUrl) {
        const released = await store.transitionAttempt({
          attemptId: begin.attemptId,
          userId: user.id,
          lockToken: begin.lockToken,
          fenceVersion: begin.fenceVersion,
          nextStatus: "session_created",
        });
        if (!released.ok) throw new ConcurrentCheckoutError();
        return begin.checkoutUrl;
      }
      const expiredRes = await store.transitionAttempt({
        attemptId: begin.attemptId,
        userId: user.id,
        lockToken: begin.lockToken,
        fenceVersion: begin.fenceVersion,
        nextStatus: "expired",
      });
      if (!expiredRes.ok) throw new ConcurrentCheckoutError();
      continue;
    }

    if (begin.action === "switch_plan_expire_first") {
      try {
        const identity = await resolveCanonicalStripeIdentity(user.id, begin.stripeCustomerId, deps);
        if (identity.blockingSubscription) {
          await safeSync(
            deps.syncSubscription,
            user.id,
            identity.blockingSubscription.subscription,
            identity.blockingSubscription.customerId,
          );
          await store.transitionAttempt({
            attemptId: begin.attemptId,
            userId: user.id,
            lockToken: begin.lockToken,
            fenceVersion: begin.fenceVersion,
            nextStatus: "completed",
            stripeCustomerId: identity.blockingSubscription.customerId,
          });
          throw new ExistingSubscriptionError(identity.blockingSubscription.subscription.status);
        }

        if (begin.stripeSessionId && deps.retrieveCheckoutSession) {
          const prev = await deps.retrieveCheckoutSession(begin.stripeSessionId);
          if (prev?.status === "complete") {
            await store.transitionAttempt({
              attemptId: begin.attemptId,
              userId: user.id,
              lockToken: begin.lockToken,
              fenceVersion: begin.fenceVersion,
              nextStatus: "completed",
            });
            throw new ExistingSubscriptionError("active");
          }
        }

        await safeExpireSession(deps.expireCheckoutSession, begin.stripeSessionId);
      } catch (err) {
        if (!(err instanceof ExistingSubscriptionError)) {
          try {
            await store.transitionAttempt({
              attemptId: begin.attemptId,
              userId: user.id,
              lockToken: begin.lockToken,
              fenceVersion: begin.fenceVersion,
              nextStatus: "uncertain",
              errorCode: errorCodeOf(err),
            });
          } catch {
            // Lease expiry enforces reconciliation.
          }
        }
        throw err;
      }
      const expiredRes = await store.transitionAttempt({
        attemptId: begin.attemptId,
        userId: user.id,
        lockToken: begin.lockToken,
        fenceVersion: begin.fenceVersion,
        nextStatus: "expired",
        errorCode: "plan_switched",
      });
      if (!expiredRes.ok) throw new ConcurrentCheckoutError();
      continue;
    }

    if (begin.action === "reconcile_uncertain") {
      // Reconciliación obligatoria antes de permitir un nuevo intento de compra.
      const identity = await resolveCanonicalStripeIdentity(user.id, begin.stripeCustomerId, deps);
      if (identity.blockingSubscription) {
        await safeSync(
          deps.syncSubscription,
          user.id,
          identity.blockingSubscription.subscription,
          identity.blockingSubscription.customerId,
        );
        await store.transitionAttempt({
          attemptId: begin.attemptId,
          userId: user.id,
          lockToken: begin.lockToken,
          fenceVersion: begin.fenceVersion,
          nextStatus: "completed",
          stripeCustomerId: identity.blockingSubscription.customerId,
        });
        throw new ExistingSubscriptionError(identity.blockingSubscription.subscription.status);
      }

      if (begin.stripeSessionId && deps.retrieveCheckoutSession) {
        const prevSession = await deps.retrieveCheckoutSession(begin.stripeSessionId);
        if (prevSession?.status === "complete") {
          await store.transitionAttempt({
            attemptId: begin.attemptId,
            userId: user.id,
            lockToken: begin.lockToken,
            fenceVersion: begin.fenceVersion,
            nextStatus: "completed",
          });
          throw new ExistingSubscriptionError("active");
        }
        if (prevSession?.status === "open" && prevSession.url && prevSession.priceId === deps.priceId) {
          const rec = await store.recordSession({
            attemptId: begin.attemptId,
            userId: user.id,
            lockToken: begin.lockToken,
            fenceVersion: begin.fenceVersion,
            stripeCustomerId: identity.canonicalCustomerId,
            stripeSessionId: prevSession.id,
            checkoutUrl: prevSession.url,
          });
          if (!rec.ok) throw new ConcurrentCheckoutError();
          return prevSession.url;
        }
        if (prevSession?.status === "open") {
          await safeExpireSession(deps.expireCheckoutSession, prevSession.id);
        }
      }

      // Si el intento incierto era para el MISMO precio, reutiliza su misma idempotency_key estable.
      if (begin.priceId === deps.priceId) {
        return executeFencedStripeCheckout(user, begin, deps, store, identity);
      }

      // Precio distinto: expira sesiones abiertas del intento anterior y adquiere uno nuevo.
      await reuseOrExpireOpenSessions(user.id, identity.allCustomerIds, {
        ...deps,
        priceId: "__expire_all__",
      });
      const expiredRes = await store.transitionAttempt({
        attemptId: begin.attemptId,
        userId: user.id,
        lockToken: begin.lockToken,
        fenceVersion: begin.fenceVersion,
        nextStatus: "expired",
        errorCode: "uncertain_reconciled_plan_switch",
      });
      if (!expiredRes.ok) throw new ConcurrentCheckoutError();
      continue;
    }

    // begin.action === "acquired"
    return executeFencedStripeCheckout(user, begin, deps, store);
  }

  throw new ConcurrentCheckoutError();
}

async function createCheckoutUrlStateless(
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

  if (!customerId && deps.createCustomer) {
    const created = await deps.createCustomer(user.id, user.email);
    if (isOwnedByOtherUser(created.metadata, user.id)) {
      throw new AccountOwnershipMismatchError();
    }
    customerId = created.id;
    allCustomerIds.push(created.id);
    await safeBindCustomer(deps.bindCustomerId, user.id, created.id);
  }

  const reusable = await reuseOrExpireOpenSessions(user.id, allCustomerIds, deps);
  if (reusable) return reusable.url;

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

  const converged = await convergePostCreateOpenSessions(user.id, allCustomerIds, session.id, session.url, deps);
  return converged.url;
}

export async function buildCheckoutUrl(
  user: { id: string; email?: string | null },
  deps: BuildCheckoutDeps,
): Promise<string> {
  // Cuando hay checkoutStore persistente en PostgreSQL, el mutex distribuido es la fuente de verdad
  // (no dependemos de bloqueos en memoria; las instancias concurrentes se serializan en PostgreSQL).
  if (deps.checkoutStore) {
    return createCheckoutUrlWithStore(user, deps, deps.checkoutStore);
  }

  const existing = inFlightCheckouts.get(user.id);
  if (existing) {
    if (existing.priceId === deps.priceId) {
      return existing.promise;
    }
    throw new ConcurrentCheckoutError();
  }

  const promise = createCheckoutUrlStateless(user, deps).finally(() => {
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
