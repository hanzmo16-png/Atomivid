export const ACTIVE_SUBSCRIPTION_STATUSES = ["active", "trialing"] as const;
export const PAYMENT_ISSUE_SUBSCRIPTION_STATUSES = ["past_due", "unpaid"] as const;
export const PAUSED_SUBSCRIPTION_STATUSES = ["paused"] as const;
export const PENDING_SUBSCRIPTION_STATUSES = ["incomplete"] as const;
export const TERMINAL_SUBSCRIPTION_STATUSES = ["canceled", "incomplete_expired"] as const;
export const CHECKOUT_ALLOWED_SUBSCRIPTION_STATUSES = ["none", "canceled", "incomplete_expired"] as const;

export function isSubscriptionActive(status: string | null | undefined): boolean {
  return !!status && (ACTIVE_SUBSCRIPTION_STATUSES as readonly string[]).includes(status);
}

export function isSubscriptionPaymentIssue(status: string | null | undefined): boolean {
  return !!status && (PAYMENT_ISSUE_SUBSCRIPTION_STATUSES as readonly string[]).includes(status);
}

export function isSubscriptionPaused(status: string | null | undefined): boolean {
  return !!status && (PAUSED_SUBSCRIPTION_STATUSES as readonly string[]).includes(status);
}

export function isSubscriptionPending(status: string | null | undefined): boolean {
  return !!status && (PENDING_SUBSCRIPTION_STATUSES as readonly string[]).includes(status);
}

export function isSubscriptionTerminated(status: string | null | undefined): boolean {
  return !!status && (TERMINAL_SUBSCRIPTION_STATUSES as readonly string[]).includes(status);
}

export const STATUS_LABEL: Record<string, string> = {
  none: "Sin suscripción",
  active: "Activa",
  trialing: "En prueba",
  past_due: "Pago pendiente",
  paused: "Pausada",
  canceled: "Cancelada",
  unpaid: "Impaga",
  incomplete: "Incompleta",
  incomplete_expired: "Expirada",
};

export function isKnownSubscriptionStatus(status: string | null | undefined): boolean {
  return !status || Object.prototype.hasOwnProperty.call(STATUS_LABEL, status);
}

/**
 * Fail-closed: only absence of a live subscription or a terminal Stripe state
 * permits opening a new Checkout Session. Any active, past_due, unpaid, paused,
 * incomplete or unrecognized status blocks duplicate purchases.
 */
export function canStartNewCheckout(status: string | null | undefined): boolean {
  if (!status) return true;
  return (CHECKOUT_ALLOWED_SUBSCRIPTION_STATUSES as readonly string[]).includes(status);
}
