/**
 * RESOURCE SENTINEL — motivo exacto y acción recomendada (vista pura, sin React).
 *
 * Traduce los códigos cerrados del motor (readiness por producto y estado por proveedor) a una frase que el
 * administrador entiende y a la acción concreta que lo resuelve, indicando QUIÉN debe actuar.
 * No decide nada: no cambia semáforos, no habilita gasto y no convierte estimaciones en saldo.
 */

export type ActionOwner = "dueño" | "técnico" | "automático";
export type BlockerExplanation = { code: string; text: string; action: string; owner: ActionOwner };

/** Códigos de readiness (src/lib/supply/quality-readiness.ts) → texto y acción. */
export const BLOCKERS: Record<string, Omit<BlockerExplanation, "code">> = {
  OBSERVATION_MISSING: {
    text: "Un proveedor que el producto necesita no tiene política de suministro ni lecturas en el Sentinel.",
    action: "Configurar su política de suministro; si el proveedor es gratuito (sin billetera), revisar la lista de proveedores del producto con Codex (quality-loop/policy).",
    owner: "técnico",
  },
  BALANCE_STALE: {
    text: "La última lectura de saldo por API tiene más de 5 minutos: no autoriza gasto.",
    action: "El observador de GitHub se ejecuta cada 4–9 h, no cada 5 min. Autorizar el cron de 5 min en Vercel (texto A de docs/proposals/resource-sentinel-cert/APPROVAL.md) o ejecutar «Atomivid provider balances» justo antes de producir.",
    owner: "dueño",
  },
  BALANCE_ESTIMATED: {
    text: "Solo hay un saldo estimado o registrado a mano.",
    action: "Un estimado nunca autoriza gasto. Hace falta una lectura de la API del proveedor (api_confirmed) vigente.",
    owner: "dueño",
  },
  BALANCE_UNKNOWN: {
    text: "No existe ninguna lectura de saldo verificable.",
    action: "Verificar la clave de lectura de saldo del proveedor y ejecutar el observador de saldos.",
    owner: "técnico",
  },
  FREE_CAPACITY_UNKNOWN: {
    text: "El saldo libre (saldo − reservado − comprometido) no se puede certificar.",
    action: "Se resuelve solo cuando el saldo es real y vigente y la contabilidad del proveedor está conciliada.",
    owner: "automático",
  },
  FREE_CAPACITY_NOT_POSITIVE: {
    text: "El saldo libre está agotado.",
    action: "Recargar en la consola del proveedor.",
    owner: "dueño",
  },
  CROSS_PRODUCT_LEDGER_UNVERIFIED: {
    text: "Audio y Podcast reservan fuera del ledger común: el consumo conjunto no está conciliado.",
    action: "Aplicar el contrato de reserva de Audio (migración B de APPROVAL.md) con respaldo restaurable verificado; después, acreditar la cobertura con pruebas.",
    owner: "dueño",
  },
  ADMISSION_UNVERIFIED_OR_REFUSED: {
    text: "El control de admisión del proveedor no está en verde.",
    action: "Depende de los motivos anteriores: con saldo real vigente, saldo libre certificado y la guarda de suministro en GREEN, se levanta sola.",
    owner: "automático",
  },
  WORKER_CAPACITY_UNVERIFIED_OR_UNAVAILABLE: {
    text: "No hay una medición vigente de workers libres.",
    action: "Revisar la telemetría de workers (token de lectura de GitHub Actions y __global__.max_concurrent).",
    owner: "técnico",
  },
  WORKER_COVERAGE_UNVERIFIED: {
    text: "Los workers de Audio/Podcast no están cubiertos por la medición.",
    action: "Ampliar la telemetría de workers a los flujos de Audio y Podcast.",
    owner: "técnico",
  },
  READINESS_UNAVAILABLE: {
    text: "No se pudo calcular la disponibilidad de recursos de este producto en esta lectura.",
    action: "Revisar el motor de Resource Sentinel; mientras tanto el producto se trata como bloqueado.",
    owner: "técnico",
  },
  REGISTRY_UNAVAILABLE: {
    text: "El registro de saldos con origen no está disponible (la tabla aún no existe o no se pudo leer).",
    action: "Verificar un respaldo restaurable y aplicar supabase/migrations/20261130150000_pi_balance_registry.sql con el workflow manual (respaldo_verificado=true).",
    owner: "dueño",
  },
  REGISTRY_MISSING: {
    text: "El registro no tiene ningún saldo para este proveedor.",
    action: "Registrar la observación con su origen; solo una lectura api_confirmed vigente cuenta como saldo.",
    owner: "dueño",
  },
  REGISTRY_MANUAL_OBSERVATION_ONLY: {
    text: "El registro solo tiene una observación manual: no es saldo confirmado.",
    action: "Confirmar el saldo con la API del proveedor; la observación manual queda como referencia.",
    owner: "dueño",
  },
  REGISTRY_ESTIMATE_ONLY: {
    text: "El registro solo tiene una estimación: no es saldo confirmado.",
    action: "Confirmar el saldo con la API del proveedor.",
    owner: "dueño",
  },
  REGISTRY_EXPIRED: {
    text: "El saldo registrado caducó.",
    action: "Registrar una lectura nueva; lo vencido no cuenta.",
    owner: "dueño",
  },
  REGISTRY_SUBSCRIPTION_UNCONFIRMED: {
    text: "Solo hay créditos de suscripción sin confirmar: no cuentan.",
    action: "Confirmar los créditos con la API del proveedor.",
    owner: "dueño",
  },
  REGISTRY_CONFIRMED_NOT_POSITIVE: {
    text: "La lectura confirmada indica saldo cero.",
    action: "Recargar en la consola del proveedor.",
    owner: "dueño",
  },
};

export function explainBlocker(code: string): BlockerExplanation {
  const known = BLOCKERS[code];
  return known ? { code, ...known } : { code, text: "Motivo no catalogado del motor.", action: "Revisar el motor de Resource Sentinel.", owner: "técnico" };
}

export const PRODUCT_NAMES: Record<string, string> = {
  reels: "Reels",
  youtube: "YouTube Long Form",
  "audio-podcast": "Audio Podcast",
  "video-podcast": "Podcast audiovisual",
};

/** Proveedores sin API pública de saldo: su saldo solo puede ser estimado o manual. */
export const NO_BALANCE_API = new Set(["openai", "anthropic"]);

/** Nota del registro por proveedor (origen del último dato), sin montos. */
export const REGISTRY_NOTES: Record<string, string> = {
  CONFIRMED: "Registro: confirmación por API anotada (diagnóstico; el saldo que autoriza gasto es la lectura del observador).",
  REGISTRY_MISSING: "Registro: sin datos para este proveedor.",
  REGISTRY_MANUAL_OBSERVATION_ONLY: "Registro: solo observación manual (no es saldo confirmado).",
  REGISTRY_ESTIMATE_ONLY: "Registro: solo estimación (no es saldo confirmado).",
  REGISTRY_EXPIRED: "Registro: el último saldo registrado está vencido.",
  REGISTRY_SUBSCRIPTION_UNCONFIRMED: "Registro: créditos de suscripción sin confirmar (no cuentan).",
  REGISTRY_CONFIRMED_NOT_POSITIVE: "Registro: lectura confirmada con saldo cero.",
};

export type ProviderActionInput = {
  provider: string; name: string;
  level: "GREEN" | "YELLOW" | "RED" | "UNKNOWN";
  balanceStatus: "REAL" | "ESTIMATED" | "STALE" | "UNKNOWN";
  reason: string;
  health: string | null;
};

/** Acciones recomendadas por proveedor, de la más urgente a la menos urgente. Vacío = nada que hacer. */
export function providerActions(p: ProviderActionInput): string[] {
  const out: string[] = [];
  if (p.health === "DOWN") out.push(`Esperar a que ${p.name} se recupere; no reintentar trabajos pagados mientras tanto.`);
  if (p.level === "RED") out.push(`Recargar ya en la consola de ${p.name}.`);
  else if (p.level === "YELLOW") out.push(`Programar una recarga en la consola de ${p.name}.`);
  if (p.balanceStatus === "STALE") out.push(BLOCKERS.BALANCE_STALE.action);
  else if (p.balanceStatus === "ESTIMATED") out.push(BLOCKERS.BALANCE_ESTIMATED.action);
  else if (p.balanceStatus === "UNKNOWN") out.push(NO_BALANCE_API.has(p.provider)
    ? `${p.name} no ofrece API de saldo: registrar la observación manual como referencia; el gasto exige una confirmación por API, que hoy no existe para este proveedor.`
    : BLOCKERS.BALANCE_UNKNOWN.action);
  if (p.reason === "CROSS_PRODUCT_LEDGER_COVERAGE_UNVERIFIED") out.push(BLOCKERS.CROSS_PRODUCT_LEDGER_UNVERIFIED.action);
  else if (p.reason === "POLICY_DISABLED_OR_UNVERIFIED") out.push(`Revisar la política de suministro de ${p.name} (está deshabilitada o sin verificar).`);
  else if (p.reason === "UNRESOLVED_CHARGES") out.push("Conciliar los cargos pendientes en el ledger antes de producir.");
  return [...new Set(out)];
}
