/**
 * Configuración del canal WhatsApp del vigilante (WhatsApp Business Cloud API oficial de Meta).
 *
 * Interruptor: WHATSAPP_ALERTS_ENABLED (por defecto APAGADO). Sin él, el vigilante se comporta EXACTAMENTE como antes:
 * issue asignado a Hans + mención → GitHub le manda el correo. Los secretos viven solo en GitHub Secrets / Vercel env;
 * este módulo nunca los imprime (solo informa NOMBRES de variables faltantes).
 */
export const INCIDENT_KINDS = ["customer_failure", "critical_balance", "abnormal_spend", "proposed_fix", "incident_resolved"] as const;
export type IncidentKind = (typeof INCIDENT_KINDS)[number];

/** Precio de lista de Meta por plantilla de UTILIDAD entregada a un número +52 (vigente desde 1-oct-2026, sin IVA).
 * Fuente secundaria consultada el 9-dic-2026; DEBE verificarse contra la tarjeta oficial de Meta antes de activar. */
export const DEFAULT_UTILITY_PRICE_USD = 0.0085;
export const DEFAULTS = {
  graphVersion: "v23.0",
  dayCap: 10,
  monthCap: 100,
  monthBudgetUsd: 1,
  perRunCap: 5,
  confirmTimeoutMin: 20,
  requestTimeoutMs: 10_000,
  maxAttempts: 3,
  timezone: "America/Cancun",
} as const;

export const SECRET_NAMES = ["WHATSAPP_ACCESS_TOKEN", "WHATSAPP_PHONE_NUMBER_ID", "WHATSAPP_RECIPIENT"] as const;

export type WhatsAppConfig = {
  enabled: boolean;
  /** Habilitado Y con todos los secretos de envío presentes y bien formados. Solo entonces se usa WhatsApp. */
  usable: boolean;
  missing: string[];
  accessToken: string;
  phoneNumberId: string;
  recipient: string;
  graphVersion: string;
  dayCap: number; monthCap: number; monthBudgetUsd: number; perRunCap: number;
  pricePerMessageUsd: number; confirmTimeoutMin: number; requestTimeoutMs: number; maxAttempts: number;
  timezone: string;
  kinds: Set<IncidentKind>;
  /** Con WhatsApp activo, los issues se abren sin asignar ni mencionar a Hans (GitHub no manda correo); el correo
   * queda como RESPALDO (mención en un comentario) cuando WhatsApp falla o no confirma entrega. */
  quietGithub: boolean;
};

type Env = Record<string, string | undefined>;

export class ConfigError extends Error {}

function num(env: Env, k: string, def: number, min: number, max: number): number {
  const raw = env[k];
  if (raw == null || raw.trim() === "") return def;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min || n > max) throw new ConfigError(`WA_CONFIG_INVALID:${k}`);
  return n;
}

export function parseWhatsAppConfig(env: Env): WhatsAppConfig {
  const enabled = env.WHATSAPP_ALERTS_ENABLED === "true";
  const accessToken = (env.WHATSAPP_ACCESS_TOKEN ?? "").trim();
  const phoneNumberId = (env.WHATSAPP_PHONE_NUMBER_ID ?? "").trim();
  const recipient = (env.WHATSAPP_RECIPIENT ?? "").trim().replace(/^\+/, "");
  const missing: string[] = [];
  if (!accessToken) missing.push("WHATSAPP_ACCESS_TOKEN");
  if (!/^\d{5,20}$/.test(phoneNumberId)) missing.push("WHATSAPP_PHONE_NUMBER_ID");
  if (!/^\d{8,15}$/.test(recipient)) missing.push("WHATSAPP_RECIPIENT");
  const graphVersion = (env.WHATSAPP_GRAPH_VERSION ?? "").trim() || DEFAULTS.graphVersion;
  if (!/^v\d{1,2}\.\d$/.test(graphVersion)) throw new ConfigError("WA_CONFIG_INVALID:WHATSAPP_GRAPH_VERSION");
  const kindsRaw = (env.WHATSAPP_ALERT_KINDS ?? "").trim();
  const kinds = new Set<IncidentKind>();
  for (const k of kindsRaw ? kindsRaw.split(",").map(s => s.trim()).filter(Boolean) : INCIDENT_KINDS) {
    if (!(INCIDENT_KINDS as readonly string[]).includes(k)) throw new ConfigError("WA_CONFIG_INVALID:WHATSAPP_ALERT_KINDS");
    kinds.add(k as IncidentKind);
  }
  const cfg: WhatsAppConfig = {
    enabled, missing, accessToken, phoneNumberId, recipient, graphVersion, kinds,
    usable: false,
    dayCap: num(env, "WHATSAPP_MAX_PER_DAY", DEFAULTS.dayCap, 0, 200),
    monthCap: num(env, "WHATSAPP_MAX_PER_MONTH", DEFAULTS.monthCap, 0, 2000),
    monthBudgetUsd: num(env, "WHATSAPP_MONTHLY_BUDGET_USD", DEFAULTS.monthBudgetUsd, 0, 20),
    perRunCap: num(env, "WHATSAPP_MAX_PER_RUN", DEFAULTS.perRunCap, 0, 20),
    pricePerMessageUsd: num(env, "WHATSAPP_PRICE_PER_MESSAGE_USD", DEFAULT_UTILITY_PRICE_USD, 0.0001, 1),
    confirmTimeoutMin: num(env, "WHATSAPP_CONFIRM_TIMEOUT_MINUTES", DEFAULTS.confirmTimeoutMin, 5, 240),
    requestTimeoutMs: DEFAULTS.requestTimeoutMs,
    maxAttempts: DEFAULTS.maxAttempts,
    timezone: DEFAULTS.timezone,
    quietGithub: env.WATCHER_GITHUB_QUIET !== "false",
  };
  cfg.usable = cfg.enabled && missing.length === 0;
  return cfg;
}

/** Para el job `alert`, que NO recibe ningún secreto (invariante probado en watch.test.ts). Si WhatsApp está
 * encendido pero le faltan secretos, `notify` lo detecta y manda TODO al correo de respaldo (wa_not_configured). */
export function quietModeFromEnv(env: Env): boolean {
  return env.WHATSAPP_ALERTS_ENABLED === "true" && env.WATCHER_GITHUB_QUIET !== "false";
}
