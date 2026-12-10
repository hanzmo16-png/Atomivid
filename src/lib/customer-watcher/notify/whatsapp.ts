/**
 * Cliente mínimo de la WhatsApp Business Cloud API oficial (graph.facebook.com). Sin SDKs de terceros.
 *
 * Política anti-duplicados (un mensaje nunca debe llegar dos veces):
 *  - 2xx con messages[0].id            → aceptado (Meta lo tomó). No se reintenta jamás.
 *  - 429 o límite de tasa de Meta      → rechazado ANTES de procesar: se reintenta con espera (máx. maxAttempts).
 *  - 5xx o error de Meta ambiguo       → INCIERTO (Codex #429 F7): el cuerpo ya se envió y Meta pudo haberlo
 *    (1, 2, 131000, 131016)              aceptado antes de fallar. NO se reintenta: se espera el webhook y, si no
 *                                        confirma dentro de la ventana, sale UN correo de respaldo.
 *  - 4xx (salvo 429)                   → permanente (plantilla, número, permisos): sin reintento.
 *  - error de red sin conexión         → DNS/rechazo/red inalcanzable: no salió → se reintenta.
 *  - timeout / conexión cortada (ECONNRESET) / respuesta ilegible / 2xx sin id → INCIERTO, sin reintento.
 * Nunca se registra el token, el número destino ni el cuerpo de error (solo códigos).
 */
import type { WhatsAppConfig } from "./config";

export type SendOutcome =
  | { outcome: "accepted"; messageId: string; attempts: number }
  | { outcome: "failed"; code: string; attempts: number }
  | { outcome: "uncertain"; code: string; attempts: number };

/** Límites de tasa de Meta: la solicitud se rechazó sin procesarse (aunque llegue con HTTP 400) → reintentable. */
export const RETRYABLE_META_CODES = new Set([4, 80007, 130429]);
/** Errores «desconocido / servicio no disponible» de Meta: pudo procesarse → incierto, nunca reintento ciego. */
export const AMBIGUOUS_META_CODES = new Set([1, 2, 131000, 131016]);
const CONNECT_ERRORS = /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ECONNRESET_BEFORE_SEND|ENETUNREACH/;

export type SendDeps = { fetcher?: typeof fetch; sleep?: (ms: number) => Promise<void>; random?: () => number };

export function messagesUrl(cfg: Pick<WhatsAppConfig, "graphVersion" | "phoneNumberId">): string {
  return `https://graph.facebook.com/${cfg.graphVersion}/${cfg.phoneNumberId}/messages`;
}

export function backoffMs(attempt: number, retryAfterSec: number | null, random = Math.random): number {
  if (retryAfterSec != null && Number.isFinite(retryAfterSec) && retryAfterSec >= 0) return Math.min(retryAfterSec * 1000, 30_000);
  return Math.min(1000 * 2 ** (attempt - 1), 8000) + Math.floor(random() * 250);
}

type Classified = { kind: "accepted"; id: string } | { kind: "retry"; code: string; retryAfter: number | null } | { kind: "permanent"; code: string } | { kind: "uncertain"; code: string };

export async function classifyResponse(r: Response): Promise<Classified> {
  let j: { messages?: { id?: unknown }[]; error?: { code?: unknown } } | null = null;
  try { j = await r.json(); } catch { j = null; }
  if (r.ok) {
    const id = j?.messages?.[0]?.id;
    return typeof id === "string" && /^[A-Za-z0-9._=:+/-]{8,200}$/.test(id) ? { kind: "accepted", id } : { kind: "uncertain", code: `HTTP_${r.status}_NO_ID` };
  }
  const metaCode = typeof j?.error?.code === "number" ? j.error.code : null;
  const code = `HTTP_${r.status}${metaCode != null ? `_META_${metaCode}` : ""}`;
  const ra = Number(r.headers.get("retry-after"));
  const retryAfter = Number.isFinite(ra) && ra > 0 ? ra : null;
  if (r.status >= 500 || (metaCode != null && AMBIGUOUS_META_CODES.has(metaCode))) return { kind: "uncertain", code };
  if (r.status === 429 || (metaCode != null && RETRYABLE_META_CODES.has(metaCode))) return { kind: "retry", code, retryAfter };
  return { kind: "permanent", code };
}

export async function sendTemplateMessage(cfg: WhatsAppConfig, payload: unknown, deps: SendDeps = {}): Promise<SendOutcome> {
  if (!cfg.usable) return { outcome: "failed", code: "WA_NOT_USABLE", attempts: 0 };
  const fetcher = deps.fetcher ?? fetch;
  const sleep = deps.sleep ?? (ms => new Promise(res => setTimeout(res, ms)));
  let last = "UNKNOWN";
  for (let attempt = 1; attempt <= cfg.maxAttempts; attempt++) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), cfg.requestTimeoutMs);
    let res: Response;
    try {
      res = await fetcher(messagesUrl(cfg), {
        method: "POST", signal: ac.signal,
        headers: { authorization: `Bearer ${cfg.accessToken}`, "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
    } catch (e) {
      clearTimeout(timer);
      const err = e as { name?: string; code?: string; cause?: { code?: string }; message?: string };
      const c = String(err.code ?? err.cause?.code ?? "");
      if (err.name === "AbortError" || err.name === "TimeoutError") return { outcome: "uncertain", code: "TIMEOUT", attempts: attempt };
      if (!CONNECT_ERRORS.test(c)) return { outcome: "uncertain", code: "NETWORK_UNKNOWN", attempts: attempt };
      last = `NET_${c}`;
      if (attempt < cfg.maxAttempts) await sleep(backoffMs(attempt, null, deps.random));
      continue;
    }
    let cls: Classified;
    try { cls = await classifyResponse(res); } finally { clearTimeout(timer); }
    if (cls.kind === "accepted") return { outcome: "accepted", messageId: cls.id, attempts: attempt };
    if (cls.kind === "uncertain") return { outcome: "uncertain", code: cls.code, attempts: attempt };
    if (cls.kind === "permanent") return { outcome: "failed", code: cls.code, attempts: attempt };
    last = cls.code;
    if (attempt < cfg.maxAttempts) await sleep(backoffMs(attempt, cls.retryAfter, deps.random));
  }
  return { outcome: "failed", code: `RETRIES_EXHAUSTED:${last}`, attempts: cfg.maxAttempts };
}
