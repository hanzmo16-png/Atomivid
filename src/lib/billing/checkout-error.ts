import Stripe from "stripe";
import { MissingEnvVarError } from "@/lib/env-errors";

/**
 * Envuelve un error devuelto por una consulta de Supabase (el cliente no
 * lanza excepciones — devuelve { data, error } — así que este flujo debe
 * convertirlo explícitamente en algo que el try/catch de arriba pueda
 * clasificar en vez de ignorarlo silenciosamente como hacía el código
 * anterior).
 */
export class SupabaseQueryError extends Error {
  constructor(public readonly code: string | undefined) {
    super("Falló una consulta a Supabase en el flujo de facturación");
    this.name = "SupabaseQueryError";
  }
}

/** Stripe completó el checkout sin error pero no devolvió session.url. */
export class CheckoutUrlMissingError extends Error {
  constructor() {
    super("Stripe no devolvió una URL de checkout");
    this.name = "CheckoutUrlMissingError";
  }
}

/** El usuario ya tiene una suscripción viva, pendiente o en estado no-terminal (en BD o en Stripe). */
export class ExistingSubscriptionError extends Error {
  constructor(public readonly status: string) {
    super("El usuario ya tiene una suscripción o pago en curso");
    this.name = "ExistingSubscriptionError";
  }
}

/** Otra solicitud concurrente del mismo usuario ya está creando una sesión de pago. */
export class ConcurrentCheckoutError extends Error {
  constructor() {
    super("Ya existe un inicio de pago concurrente para esta cuenta");
    this.name = "ConcurrentCheckoutError";
  }
}

/** Inconsistencia de propiedad entre el UUID canónico de la cuenta y un recurso de Stripe. */
export class AccountOwnershipMismatchError extends Error {
  constructor() {
    super("Conflicto de propiedad de cuenta en Stripe");
    this.name = "AccountOwnershipMismatchError";
  }
}

/** El usuario no tiene cliente ni suscripción registrada en facturación para abrir el portal. */
export class NoSubscriptionError extends Error {
  constructor() {
    super("El usuario no tiene una suscripción registrada");
    this.name = "NoSubscriptionError";
  }
}

/**
 * Mensaje seguro para mostrar en /dashboard/billing?error=... — nunca
 * incluye claves, tokens ni el contenido crudo de error.message de Stripe
 * (que en teoría es texto descriptivo seguro, pero no vale la pena
 * arriesgarlo). Para variable ausente sí incluye el nombre exacto de la
 * variable (no es secreto, es justo lo que hay que corregir) y para errores
 * de Stripe incluye su "type"/"code" — el código seguro del proveedor, que
 * tampoco es secreto — para que el problema sea accionable sin adivinar.
 *
 * Regla financiera: nunca asegurar al cliente que "no se le cobró" cuando
 * el resultado financiero de una operación previa o en vuelo sea indeterminado.
 */
export function classifyBillingError(error: unknown): string {
  if (error instanceof ExistingSubscriptionError) {
    if (error.status === "incomplete") {
      return "Tienes un pago pendiente de confirmación en Stripe. No iniciamos un nuevo cobro; espera unos minutos y actualiza el estado para verificar si el pago anterior se completó.";
    }
    if (error.status === "paused") {
      return "Tu suscripción está pausada. No iniciamos un nuevo cobro; para reactivarla o cambiar de plan usa «Administrar suscripción».";
    }
    if (error.status === "past_due" || error.status === "unpaid") {
      return "Tu suscripción tiene un pago pendiente. No iniciamos un nuevo cobro; actualiza tu método de pago en «Administrar suscripción».";
    }
    return "Ya tienes una suscripción en curso. No iniciamos un nuevo cobro; para cambiar de plan usa «Administrar suscripción».";
  }

  if (error instanceof ConcurrentCheckoutError) {
    return "Ya hay una solicitud de pago en curso para tu cuenta. No iniciamos un segundo intento; espera unos segundos y revisa tu estado antes de intentar de nuevo.";
  }

  if (error instanceof AccountOwnershipMismatchError) {
    return "No pudimos validar la propiedad de tu cuenta de facturación. No iniciamos ningún cobro; contacta al soporte.";
  }

  if (error instanceof NoSubscriptionError) {
    return "Todavía no tienes una suscripción";
  }

  if (error instanceof MissingEnvVarError) {
    return `Falta configurar ${error.varName} en el servidor. Contacta al soporte.`;
  }

  if (error instanceof Stripe.errors.StripeAuthenticationError) {
    return "La clave de Stripe configurada no es válida (StripeAuthenticationError). Contacta al soporte.";
  }

  if (error instanceof Stripe.errors.StripeInvalidRequestError) {
    const param = error.param ?? "";
    if (error.code === "resource_missing" && param.includes("price")) {
      return "El precio configurado no existe o no corresponde al modo de Stripe actual (resource_missing). Contacta al soporte.";
    }
    if (param.toLowerCase().includes("url")) {
      return "La URL de retorno configurada para el pago no es válida. Contacta al soporte.";
    }
    return `Stripe rechazó la solicitud de pago (${error.code ?? "invalid_request_error"}). Contacta al soporte.`;
  }

  if (error instanceof Stripe.errors.StripeError) {
    return `No se pudo confirmar la respuesta de Stripe (${error.type}). Si ya intentaste pagar, actualiza tu estado antes de volver a intentarlo.`;
  }

  if (error instanceof SupabaseQueryError) {
    return "No se pudo verificar tu cuenta de facturación. No iniciamos ningún cobro; intenta de nuevo en un momento.";
  }

  if (error instanceof CheckoutUrlMissingError) {
    return "Stripe no devolvió un enlace de pago. Actualiza tu estado e intenta de nuevo en un momento.";
  }

  return "No se pudo confirmar el inicio del proceso de pago. Actualiza tu estado antes de volver a intentarlo.";
}

/**
 * Log de servidor seguro: solo tipo/código estructural, nunca el mensaje
 * crudo del proveedor ni ningún dato de usuario (correo, ids de Stripe,
 * etc.) — cumple "registra tipo y código del error, nunca claves, tokens,
 * correos completos ni valores secretos".
 */
export function logBillingError(context: string, error: unknown): void {
  if (error instanceof ExistingSubscriptionError) {
    console.error(`[billing] ${context}: suscripción existente bloqueó nuevo checkout`, {
      status: error.status,
    });
    return;
  }

  if (error instanceof ConcurrentCheckoutError) {
    console.error(`[billing] ${context}: solicitud de checkout concurrente rechazada`);
    return;
  }

  if (error instanceof AccountOwnershipMismatchError) {
    console.error(`[billing] ${context}: conflicto de propiedad de cuenta en Stripe`);
    return;
  }

  if (error instanceof MissingEnvVarError) {
    console.error(`[billing] ${context}: variable de entorno ausente`, {
      varName: error.varName,
    });
    return;
  }

  if (error instanceof Stripe.errors.StripeError) {
    console.error(`[billing] ${context}: error de Stripe`, {
      type: error.type,
      code: error.code,
      statusCode: error.statusCode,
    });
    return;
  }

  if (error instanceof SupabaseQueryError) {
    console.error(`[billing] ${context}: error de Supabase`, { code: error.code });
    return;
  }

  if (error instanceof Error) {
    console.error(`[billing] ${context}: ${error.name}`);
    return;
  }

  console.error(`[billing] ${context}: error desconocido`);
}
