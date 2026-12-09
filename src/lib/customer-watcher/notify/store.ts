/**
 * Registro PERSISTENTE de entregas por incidente y canal (tabla `public.notification_deliveries`, migración
 * 20261209150000). Única por (incident_key, channel, kind): una segunda corrida, un reintento del workflow o una
 * corrida concurrente no pueden reclamar el mismo envío. Los topes (día, mes, presupuesto USD) se verifican DENTRO
 * de la misma transacción que inserta el registro (`notification_claim`, con candado), no solo en el código.
 *
 * `MemoryStore` replica exactamente la semántica SQL para las pruebas locales; `SupabaseRpcStore` llama a las
 * funciones RPC (solo service_role).
 */
import { createHash } from "node:crypto";
import type { IncidentKind } from "./config";
import type { Incident } from "./templates";

export type Channel = "whatsapp" | "email";
export type DeliveryStatus = "sending" | "accepted" | "sent" | "delivered" | "read" | "failed" | "uncertain" | "queued" | "blocked";
export type Caps = { day: number; month: number; budgetUsd: number };
export type ClaimRequest = { incidentKey: string; channel: Channel; kind: IncidentKind; ref: Incident["ref"]; template: string | null; costUsd: number; caps: Caps; timezone: string };
export type ClaimResult =
  | { claimed: true; id: number; idempotencyKey: string }
  | { claimed: false; reason: "duplicate" | "day_cap" | "month_cap" | "budget"; id: number | null };
export type MarkInfo = { messageId?: string | null; errorCode?: string | null; attempts: number };
export type PendingFallback = { id: number; incidentKey: string; kind: IncidentKind; ref: Incident["ref"]; status: DeliveryStatus };
export type WebhookUpdate = { messageId: string; idempotencyKey: string | null; status: "sent" | "delivered" | "read" | "failed"; at: string; errorCode: string | null };

export interface DeliveryStore {
  claim(r: ClaimRequest): Promise<ClaimResult>;
  mark(id: number, status: "accepted" | "failed" | "uncertain", info: MarkInfo): Promise<void>;
  /** WhatsApp sin confirmación (entregado/leído) pasado el plazo, o fallido, y SIN registro de correo todavía. */
  unconfirmed(cutoffIso: string, limit: number): Promise<PendingFallback[]>;
  webhookStatus(u: WebhookUpdate): Promise<boolean>;
}

export const RANK: Record<string, number> = { sending: 0, accepted: 1, sent: 2, delivered: 3, read: 4 };
export const CONFIRMED: ReadonlySet<DeliveryStatus> = new Set(["delivered", "read"]);

export function idempotencyKeyFor(incidentKey: string, channel: Channel, kind: IncidentKind): string {
  // Misma fórmula que la SQL: 'atv-' || left(md5(incident_key || ':' || channel || ':' || kind), 24)
  return `atv-${md5(`${incidentKey}:${channel}:${kind}`).slice(0, 24)}`;
}
const md5 = (s: string) => createHash("md5").update(s).digest("hex");

/** Inicio del día y del mes en la zona del presupuesto (Cancún, UTC−5 fijo). */
export function periodStarts(nowMs: number, timezone: string): { day: number; month: number } {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date(nowMs)).map(p => [p.type, p.value]));
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  const offset = asUtc - Math.floor(nowMs / 1000) * 1000;
  return { day: Date.UTC(+parts.year, +parts.month - 1, +parts.day) - offset, month: Date.UTC(+parts.year, +parts.month - 1, 1) - offset };
}

type Row = { id: number; incidentKey: string; channel: Channel; kind: IncidentKind; ref: Incident["ref"]; idempotencyKey: string; status: DeliveryStatus; costUsd: number; createdAt: number; messageId: string | null; errorCode: string | null; attempts: number; reason: string | null };

export class MemoryStore implements DeliveryStore {
  rows: Row[] = [];
  constructor(public now: () => number = Date.now) {}
  async claim(r: ClaimRequest): Promise<ClaimResult> {
    const dup = this.rows.find(x => x.incidentKey === r.incidentKey && x.channel === r.channel && x.kind === r.kind);
    if (dup) return { claimed: false, reason: "duplicate", id: dup.id };
    let reason: "day_cap" | "month_cap" | "budget" | null = null;
    if (r.channel === "whatsapp") {
      const p = periodStarts(this.now(), r.timezone);
      const counted = this.rows.filter(x => x.channel === "whatsapp" && x.status !== "blocked");
      const day = counted.filter(x => x.createdAt >= p.day).length;
      const month = counted.filter(x => x.createdAt >= p.month);
      const spent = month.reduce((s, x) => s + x.costUsd, 0);
      if (day >= r.caps.day) reason = "day_cap";
      else if (month.length >= r.caps.month) reason = "month_cap";
      else if (spent + r.costUsd > r.caps.budgetUsd + 1e-9) reason = "budget";
    }
    const row: Row = { id: this.rows.length + 1, incidentKey: r.incidentKey, channel: r.channel, kind: r.kind, ref: r.ref, idempotencyKey: idempotencyKeyFor(r.incidentKey, r.channel, r.kind),
      status: reason ? "blocked" : r.channel === "whatsapp" ? "sending" : "queued", costUsd: reason || r.channel === "email" ? 0 : r.costUsd, createdAt: this.now(), messageId: null, errorCode: null, attempts: 0, reason };
    this.rows.push(row);
    return reason ? { claimed: false, reason, id: row.id } : { claimed: true, id: row.id, idempotencyKey: row.idempotencyKey };
  }
  async mark(id: number, status: "accepted" | "failed" | "uncertain", info: MarkInfo) {
    const row = this.rows.find(x => x.id === id);
    if (!row || row.status !== "sending") throw new Error("WA_STORE_MARK_INVALID");
    if (info.messageId && this.rows.some(x => x.messageId === info.messageId)) throw new Error("WA_STORE_MESSAGE_ID_DUP");
    Object.assign(row, { status, messageId: info.messageId ?? null, errorCode: info.errorCode ?? null, attempts: info.attempts });
  }
  async unconfirmed(cutoffIso: string, limit: number): Promise<PendingFallback[]> {
    const cutoff = Date.parse(cutoffIso);
    return this.rows.filter(x => x.channel === "whatsapp"
      && ((["sending", "accepted", "sent"].includes(x.status) && x.createdAt < cutoff) || x.status === "failed" || x.status === "uncertain")
      && !this.rows.some(e => e.channel === "email" && e.incidentKey === x.incidentKey && e.kind === x.kind))
      .slice(0, limit).map(x => ({ id: x.id, incidentKey: x.incidentKey, kind: x.kind, ref: x.ref, status: x.status }));
  }
  async webhookStatus(u: WebhookUpdate): Promise<boolean> {
    const row = this.rows.find(x => x.channel === "whatsapp" && (x.messageId === u.messageId || (!!u.idempotencyKey && x.idempotencyKey === u.idempotencyKey)));
    if (!row) return false;
    if (!row.messageId) row.messageId = u.messageId;
    if (u.status === "failed") {
      if (!["sending", "accepted", "sent", "uncertain"].includes(row.status)) return false;
      row.status = "failed"; row.errorCode = u.errorCode; return true;
    }
    const cur = row.status === "uncertain" ? 0 : RANK[row.status];
    if (cur === undefined || RANK[u.status] <= cur) return false; // nunca retrocede (read → delivered) ni revive un failed
    row.status = u.status; return true;
  }
}

/** Solo un proyecto de Supabase por HTTPS: la llave nunca viaja a otro host. */
export function supabaseRpcUrl(supabaseUrl: string, fn: string): string {
  const u = new URL(supabaseUrl);
  if (u.protocol !== "https:" || !/^[a-z0-9]{20}\.supabase\.co$/.test(u.hostname)) throw new Error("WATCH_SUPABASE_URL_INVALID");
  if (!/^notification_[a-z_]{3,40}$/.test(fn)) throw new Error("WA_STORE_RPC_INVALID");
  return `https://${u.hostname}/rest/v1/rpc/${fn}`;
}

export class SupabaseRpcStore implements DeliveryStore {
  constructor(private url: string, private key: string, private fetcher: typeof fetch = fetch) {}
  private async rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
    const r = await this.fetcher(supabaseRpcUrl(this.url, fn), {
      method: "POST", body: JSON.stringify(args), signal: AbortSignal.timeout(10_000),
      headers: { apikey: this.key, authorization: `Bearer ${this.key}`, "content-type": "application/json", accept: "application/json" },
    });
    if (!r.ok) throw new Error(`WA_STORE_HTTP_${r.status}:${fn}`); // solo el código: el cuerpo podría traer datos
    return await r.json() as T;
  }
  async claim(r: ClaimRequest): Promise<ClaimResult> {
    const j = await this.rpc<{ claimed: boolean; reason: string | null; id: number | null; idempotency_key: string | null }>("notification_claim", {
      p_incident_key: r.incidentKey, p_channel: r.channel, p_kind: r.kind, p_ref_type: r.ref.type, p_ref_number: r.ref.number, p_template: r.template,
      p_cost_usd: r.costUsd, p_day_cap: r.caps.day, p_month_cap: r.caps.month, p_month_budget_usd: r.caps.budgetUsd, p_tz: r.timezone,
    });
    if (j.claimed && j.id != null && j.idempotency_key) return { claimed: true, id: j.id, idempotencyKey: j.idempotency_key };
    if (!j.claimed && ["duplicate", "day_cap", "month_cap", "budget"].includes(String(j.reason))) return { claimed: false, reason: j.reason as "duplicate", id: j.id };
    throw new Error("WA_STORE_CLAIM_INVALID");
  }
  async mark(id: number, status: "accepted" | "failed" | "uncertain", info: MarkInfo) {
    const ok = await this.rpc<boolean>("notification_mark", { p_id: id, p_status: status, p_provider_message_id: info.messageId ?? null, p_error_code: info.errorCode ?? null, p_attempts: info.attempts });
    if (ok !== true) throw new Error("WA_STORE_MARK_INVALID");
  }
  async unconfirmed(cutoffIso: string, limit: number): Promise<PendingFallback[]> {
    const rows = await this.rpc<{ id: number; incident_key: string; kind: IncidentKind; ref_type: "issue" | "pull"; ref_number: number; status: DeliveryStatus }[]>("notification_unconfirmed", { p_cutoff: cutoffIso, p_limit: limit });
    return rows.map(x => ({ id: x.id, incidentKey: x.incident_key, kind: x.kind, ref: { type: x.ref_type, number: x.ref_number }, status: x.status }));
  }
  async webhookStatus(u: WebhookUpdate): Promise<boolean> {
    return (await this.rpc<boolean>("notification_webhook_status", { p_message_id: u.messageId, p_idempotency_key: u.idempotencyKey, p_status: u.status, p_at: u.at, p_error_code: u.errorCode })) === true;
  }
}
