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
export type DeliveryStatus = "claimed" | "sending" | "accepted" | "sent" | "delivered" | "read" | "failed" | "uncertain" | "queued" | "posted" | "suppressed" | "blocked";
export type Caps = { day: number; month: number; budgetUsd: number };
export type ClaimRequest = {
  incidentKey: string; channel: Channel; kind: IncidentKind; ref: Incident["ref"]; template: string | null; costUsd: number; caps: Caps; timezone: string;
  /** Correo: motivo del respaldo y si GitHub ya mandó el correo (fila 'suppressed', no se publica). */
  fallbackReason?: string | null; suppressed?: boolean;
};
export type ClaimResult =
  | { claimed: true; id: number; idempotencyKey: string }
  | { claimed: false; reason: "duplicate" | "day_cap" | "month_cap" | "budget"; id: number | null };
export type MarkInfo = { messageId?: string | null; errorCode?: string | null; attempts: number };
export type MarkResult = "ok" | "conflict";
export type PendingFallback = { id: number; incidentKey: string; kind: IncidentKind; ref: Incident["ref"]; status: DeliveryStatus };
export type PendingEmail = { id: number; incidentKey: string; kind: IncidentKind; ref: Incident["ref"]; idempotencyKey: string; reason: string };
export type WebhookUpdate = { messageId: string; idempotencyKey: string | null; status: "sent" | "delivered" | "read" | "failed"; at: string; errorCode: string | null };
export type ApplyOutcome = "applied" | "ignored" | "orphan" | "conflict" | "error";
export type IngestResult = { stored: number; duplicates: number; invalid: number; applied: number; ignored: number; orphan: number; conflict: number; errors: number };

/** Arrendamiento de un envío (s): mayor que el peor caso de sendTemplateMessage (3 × 10 s + esperas ≤ 8 s). */
export const LEASE_SECONDS = 120;
/** Correos 'queued' se re-entregan (en rotación) al job fallback durante este plazo, hasta que fallback-confirm los
 * marca 'posted'. El marcador en GitHub evita duplicados entre tanto. */
export const EMAIL_REDELIVERY_MS = 7 * 24 * 3_600_000;

export interface DeliveryStore {
  /** WhatsApp → 'claimed' con arrendamiento; correo → 'queued' (o 'suppressed'). Topes en la misma transacción. */
  claim(r: ClaimRequest): Promise<ClaimResult>;
  /** claimed (arrendamiento vigente) → sending, justo antes de llamar a Meta. false = NO llamar a Meta. */
  beginSend(id: number): Promise<boolean>;
  /** Resultado desde 'sending'; si el webhook ya enlazó ESTE wamid es 'ok' sin retroceder; otro wamid = 'conflict'. */
  mark(id: number, status: "accepted" | "failed" | "uncertain", info: MarkInfo): Promise<MarkResult>;
  /** Arrendamientos vencidos: claimed → failed, sending → uncertain. Nunca reenvía. */
  reap(): Promise<number>;
  /** WhatsApp fallido (inmediato) o sin confirmación pasada la ventana, y SIN registro de correo todavía. */
  unconfirmed(cutoffIso: string, limit: number): Promise<PendingFallback[]>;
  /** Correos 'queued' creados desde sinceIso, en rotación (nunca entregados primero; marca emitted_at). */
  emailPending(sinceIso: string, limit: number): Promise<PendingEmail[]>;
  /** Confirmación durable: 'queued' → 'posted' para las claves publicadas (o ya publicadas) por el job fallback. */
  confirmEmails(keys: string[]): Promise<number>;
  /** Bandeja durable: guarda (idempotente) y aplica en línea. Lanza si no pudo GUARDAR (→ 503 en la ruta). */
  ingest(updates: WebhookUpdate[], bodySha256: string | null): Promise<IngestResult>;
  /** Reaplica eventos pendientes (huérfanos / errores tras una caída). */
  replayInbox(limit: number): Promise<number>;
}

export const RANK: Record<string, number> = { claimed: 0, sending: 0, uncertain: 0, accepted: 1, sent: 2, delivered: 3, read: 4 };
export const CONFIRMED: ReadonlySet<DeliveryStatus> = new Set(["delivered", "read"]);
export const INGEST_ZERO: IngestResult = { stored: 0, duplicates: 0, invalid: 0, applied: 0, ignored: 0, orphan: 0, conflict: 0, errors: 0 };

export function idempotencyKeyFor(incidentKey: string, channel: Channel, kind: IncidentKind): string {
  // Misma fórmula que la SQL: 'atv-' || left(md5(incident_key || ':' || channel || ':' || kind), 24)
  return `atv-${md5(`${incidentKey}:${channel}:${kind}`).slice(0, 24)}`;
}
const md5 = (s: string) => createHash("md5").update(s).digest("hex");
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
/** Misma fórmula que la SQL: sha256(message_id || ':' || status). */
export const eventKeyFor = (u: Pick<WebhookUpdate, "messageId" | "status">) => sha256(`${u.messageId}:${u.status}`);

/** Inicio del día y del mes en la zona del presupuesto (Cancún, UTC−5 fijo). */
export function periodStarts(nowMs: number, timezone: string): { day: number; month: number } {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date(nowMs)).map(p => [p.type, p.value]));
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  const offset = asUtc - Math.floor(nowMs / 1000) * 1000;
  return { day: Date.UTC(+parts.year, +parts.month - 1, +parts.day) - offset, month: Date.UTC(+parts.year, +parts.month - 1, 1) - offset };
}

type Row = { id: number; incidentKey: string; channel: Channel; kind: IncidentKind; ref: Incident["ref"]; idempotencyKey: string; status: DeliveryStatus; costUsd: number; createdAt: number; messageId: string | null; errorCode: string | null; attempts: number; reason: string | null; leaseExpiresAt: number | null; fallbackReason: string | null; emittedAt: number | null; emitCount: number };
type InboxEvent = WebhookUpdate & { id: number; eventKey: string; receivedAt: number; appliedAt: number | null; outcome: ApplyOutcome | "expired" | null; attempts: number };
const MSG = /^[A-Za-z0-9._=:+/-]{8,200}$/;

/** Réplica en memoria de la semántica SQL (20261209150000 + 20261209170000) para pruebas. `failNext` simula caídas. */
export class MemoryStore implements DeliveryStore {
  rows: Row[] = [];
  inbox: InboxEvent[] = [];
  /** Simulación de caídas: "ingest" = Supabase no responde al guardar; "apply" = falla al aplicar (el evento sí se guardó). */
  down = new Set<"ingest" | "apply" | "mark" | "all">();
  constructor(public now: () => number = Date.now) {}
  private check(op: "ingest" | "apply" | "mark" | "other") {
    if (this.down.has("all") || (op !== "other" && op !== "apply" && this.down.has(op))) throw new Error(`WA_STORE_HTTP_503:${op}`);
  }
  async claim(r: ClaimRequest): Promise<ClaimResult> {
    this.check("other");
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
    const status: DeliveryStatus = reason ? "blocked" : r.channel === "whatsapp" ? "claimed" : r.suppressed ? "suppressed" : "queued";
    const row: Row = { id: this.rows.length + 1, incidentKey: r.incidentKey, channel: r.channel, kind: r.kind, ref: r.ref, idempotencyKey: idempotencyKeyFor(r.incidentKey, r.channel, r.kind),
      status, costUsd: reason || r.channel === "email" ? 0 : r.costUsd, createdAt: this.now(), messageId: null, errorCode: null, attempts: 0, reason,
      leaseExpiresAt: status === "claimed" ? this.now() + LEASE_SECONDS * 1000 : null, fallbackReason: r.channel === "email" ? r.fallbackReason ?? null : null, emittedAt: null, emitCount: 0 };
    this.rows.push(row);
    return reason ? { claimed: false, reason, id: row.id } : { claimed: true, id: row.id, idempotencyKey: row.idempotencyKey };
  }
  async beginSend(id: number): Promise<boolean> {
    this.check("other");
    const row = this.rows.find(x => x.id === id && x.channel === "whatsapp");
    if (!row || row.status !== "claimed" || (row.leaseExpiresAt ?? 0) <= this.now()) return false;
    row.status = "sending"; row.leaseExpiresAt = this.now() + LEASE_SECONDS * 1000; return true;
  }
  async mark(id: number, status: "accepted" | "failed" | "uncertain", info: MarkInfo): Promise<MarkResult> {
    this.check("mark");
    const row = this.rows.find(x => x.id === id && x.channel === "whatsapp");
    const mid = info.messageId ?? null;
    if (mid !== null && !MSG.test(mid)) throw new Error("WA_STORE_MARK_INVALID");
    if (!row) return "conflict";
    if (mid && this.rows.some(x => x.messageId === mid && x.id !== id)) return "conflict";
    if (row.status === "sending" && (row.messageId === null || row.messageId === mid)) {
      Object.assign(row, { status, messageId: mid ?? row.messageId, errorCode: info.errorCode ?? null, attempts: info.attempts, leaseExpiresAt: null });
    } else if (mid && row.messageId === mid) {
      row.attempts = info.attempts; row.leaseExpiresAt = null;
    } else if (status === "accepted" && mid && row.messageId === null && row.status === "uncertain") {
      row.messageId = mid; row.attempts = info.attempts;
    } else return "conflict";
    if (mid) for (const e of this.inbox.filter(e => e.messageId === mid && e.appliedAt === null)) this.applyEvent(e);
    return "ok";
  }
  async reap(): Promise<number> {
    this.check("other");
    let n = 0;
    for (const r of this.rows) {
      if (r.channel !== "whatsapp" || r.leaseExpiresAt === null || r.leaseExpiresAt > this.now()) continue;
      if (r.status === "claimed") { r.status = "failed"; r.errorCode = "LEASE_EXPIRED_BEFORE_SEND"; n++; }
      else if (r.status === "sending") { r.status = "uncertain"; r.errorCode = "LEASE_EXPIRED_DURING_SEND"; n++; }
    }
    return n;
  }
  async unconfirmed(cutoffIso: string, limit: number): Promise<PendingFallback[]> {
    this.check("other");
    const cutoff = Date.parse(cutoffIso);
    return this.rows.filter(x => x.channel === "whatsapp"
      && (x.status === "failed" || (["claimed", "sending", "accepted", "sent", "uncertain"].includes(x.status) && x.createdAt < cutoff))
      && !this.rows.some(e => e.channel === "email" && e.incidentKey === x.incidentKey && e.kind === x.kind))
      .slice(0, limit).map(x => ({ id: x.id, incidentKey: x.incidentKey, kind: x.kind, ref: x.ref, status: x.status }));
  }
  async emailPending(sinceIso: string, limit: number): Promise<PendingEmail[]> {
    this.check("other");
    const since = Date.parse(sinceIso);
    const pick = this.rows.filter(x => x.channel === "email" && x.status === "queued" && x.createdAt >= since)
      .sort((a, b) => (a.emittedAt ?? -Infinity) - (b.emittedAt ?? -Infinity) || a.id - b.id).slice(0, limit);
    for (const x of pick) { x.emittedAt = this.now(); x.emitCount++; }
    return pick.sort((a, b) => a.createdAt - b.createdAt || a.id - b.id)
      .map(x => ({ id: x.id, incidentKey: x.incidentKey, kind: x.kind, ref: x.ref, idempotencyKey: x.idempotencyKey, reason: x.fallbackReason ?? "not_confirmed" }));
  }
  async confirmEmails(keys: string[]): Promise<number> {
    this.check("other");
    if (keys.length > 1000 || keys.some(k => !/^atv-[a-f0-9]{24}$/.test(k))) throw new Error("NOTIFICATION_POSTED_INVALID");
    let n = 0;
    for (const x of this.rows) if (x.channel === "email" && x.status === "queued" && keys.includes(x.idempotencyKey)) { x.status = "posted"; n++; }
    return n;
  }
  /** Igual que whatsapp_apply_event. */
  private applyEvent(e: InboxEvent): ApplyOutcome {
    if (this.down.has("apply")) { e.outcome = "error"; e.attempts++; return "error"; }
    e.attempts++;
    let row = this.rows.find(x => x.channel === "whatsapp" && x.messageId === e.messageId);
    let out: ApplyOutcome | null = null;
    if (row) { if (e.idempotencyKey && e.idempotencyKey !== row.idempotencyKey) out = "conflict"; }
    else if (e.idempotencyKey) {
      row = this.rows.find(x => x.channel === "whatsapp" && x.idempotencyKey === e.idempotencyKey);
      if (row && row.messageId !== null && row.messageId !== e.messageId) out = "conflict";
    }
    if (!row) { e.outcome = "orphan"; return "orphan"; }
    if (!out) {
      if (row.messageId === null) row.messageId = e.messageId;
      if (e.status === "failed") {
        if (["claimed", "sending", "accepted", "sent", "uncertain"].includes(row.status)) { row.status = "failed"; row.errorCode = e.errorCode; out = "applied"; } else out = "ignored";
      } else {
        const cur = RANK[row.status];
        if (cur !== undefined && RANK[e.status] > cur) { row.status = e.status; out = "applied"; } else out = "ignored";
      }
    }
    e.outcome = out; e.appliedAt = this.now();
    return out;
  }
  async ingest(updates: WebhookUpdate[], _bodySha256: string | null): Promise<IngestResult> {
    void _bodySha256;
    this.check("ingest");
    const res = { ...INGEST_ZERO };
    for (const u of updates) {
      if (!MSG.test(u.messageId) || !["sent", "delivered", "read", "failed"].includes(u.status) || (u.idempotencyKey !== null && !/^atv-[a-f0-9]{24}$/.test(u.idempotencyKey))) { res.invalid++; continue; }
      const eventKey = eventKeyFor(u);
      let e = this.inbox.find(x => x.eventKey === eventKey);
      if (e) { res.duplicates++; if (e.appliedAt !== null) continue; }
      else { e = { ...u, id: this.inbox.length + 1, eventKey, receivedAt: this.now(), appliedAt: null, outcome: null, attempts: 0 }; this.inbox.push(e); res.stored++; }
      const o = this.applyEvent(e);
      if (o === "applied") res.applied++; else if (o === "ignored") res.ignored++; else if (o === "orphan") res.orphan++; else if (o === "conflict") res.conflict++; else res.errors++;
    }
    return res;
  }
  async replayInbox(limit: number): Promise<number> {
    this.check("other");
    let n = 0;
    for (const e of this.inbox) if (e.appliedAt === null && this.now() - e.receivedAt > 7 * 86_400_000) { e.outcome = "expired"; e.appliedAt = this.now(); }
    const linkable = (e: InboxEvent) => e.outcome === null || e.outcome === "error"
      || this.rows.some(d => d.channel === "whatsapp" && (d.messageId === e.messageId || (e.idempotencyKey !== null && d.idempotencyKey === e.idempotencyKey)));
    for (const e of this.inbox.filter(x => x.appliedAt === null && linkable(x)).slice(0, limit)) if (["applied", "ignored", "conflict"].includes(this.applyEvent(e))) n++;
    return n;
  }
  /** Atajo de pruebas: un solo estado por la bandeja. true = cambió el estado. */
  async webhookStatus(u: WebhookUpdate): Promise<boolean> { return (await this.ingest([u], null)).applied === 1; }
}

/** Solo un proyecto de Supabase por HTTPS: la llave nunca viaja a otro host. */
export function supabaseRpcUrl(supabaseUrl: string, fn: string): string {
  const u = new URL(supabaseUrl);
  if (u.protocol !== "https:" || !/^[a-z0-9]{20}\.supabase\.co$/.test(u.hostname)) throw new Error("WATCH_SUPABASE_URL_INVALID");
  if (!/^(notification|whatsapp)_[a-z_]{3,40}$/.test(fn)) throw new Error("WA_STORE_RPC_INVALID");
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
      p_lease_seconds: LEASE_SECONDS, p_fallback_reason: r.fallbackReason ?? null, p_suppressed: r.suppressed === true,
    });
    if (j.claimed && j.id != null && j.idempotency_key) return { claimed: true, id: j.id, idempotencyKey: j.idempotency_key };
    if (!j.claimed && ["duplicate", "day_cap", "month_cap", "budget"].includes(String(j.reason))) return { claimed: false, reason: j.reason as "duplicate", id: j.id };
    throw new Error("WA_STORE_CLAIM_INVALID");
  }
  async beginSend(id: number): Promise<boolean> {
    return (await this.rpc<boolean>("notification_begin_send", { p_id: id, p_lease_seconds: LEASE_SECONDS })) === true;
  }
  async mark(id: number, status: "accepted" | "failed" | "uncertain", info: MarkInfo): Promise<MarkResult> {
    const r = await this.rpc<string>("notification_mark", { p_id: id, p_status: status, p_provider_message_id: info.messageId ?? null, p_error_code: info.errorCode ?? null, p_attempts: info.attempts });
    if (r === "ok" || r === "conflict") return r;
    throw new Error("WA_STORE_MARK_INVALID");
  }
  async reap(): Promise<number> { return Number(await this.rpc<number>("notification_reap", {})) || 0; }
  async unconfirmed(cutoffIso: string, limit: number): Promise<PendingFallback[]> {
    const rows = await this.rpc<{ id: number; incident_key: string; kind: IncidentKind; ref_type: "issue" | "pull"; ref_number: number; status: DeliveryStatus }[]>("notification_unconfirmed", { p_cutoff: cutoffIso, p_limit: limit });
    return rows.map(x => ({ id: x.id, incidentKey: x.incident_key, kind: x.kind, ref: { type: x.ref_type, number: x.ref_number }, status: x.status }));
  }
  async emailPending(sinceIso: string, limit: number): Promise<PendingEmail[]> {
    const rows = await this.rpc<{ id: number; incident_key: string; kind: IncidentKind; ref_type: "issue" | "pull"; ref_number: number; idempotency_key: string; fallback_reason: string | null }[]>("notification_email_pending", { p_since: sinceIso, p_limit: limit });
    return rows.map(x => ({ id: x.id, incidentKey: x.incident_key, kind: x.kind, ref: { type: x.ref_type, number: x.ref_number }, idempotencyKey: x.idempotency_key, reason: x.fallback_reason ?? "not_confirmed" }));
  }
  async ingest(updates: WebhookUpdate[], bodySha256: string | null): Promise<IngestResult> {
    return parseIngestResult(await this.rpc<unknown>("whatsapp_webhook_ingest", { p_events: toIngestEvents(updates), p_body_sha256: bodySha256 }));
  }
  async confirmEmails(keys: string[]): Promise<number> { return Number(await this.rpc<number>("notification_email_posted", { p_keys: keys })) || 0; }
  async replayInbox(limit: number): Promise<number> { return Number(await this.rpc<number>("whatsapp_inbox_replay", { p_limit: limit })) || 0; }
}

/** Forma de p_events de whatsapp_webhook_ingest (compartida con la ruta del webhook). */
export function toIngestEvents(updates: WebhookUpdate[]) {
  return updates.map(u => ({ message_id: u.messageId, status: u.status, idempotency_key: u.idempotencyKey, at: u.at, error_code: u.errorCode }));
}
/** Valida la respuesta de whatsapp_webhook_ingest; una forma inesperada = no sabemos si se guardó → error (503). */
export function parseIngestResult(x: unknown): IngestResult {
  const o = (x ?? {}) as Record<string, unknown>;
  const out = { ...INGEST_ZERO };
  for (const k of Object.keys(INGEST_ZERO) as (keyof IngestResult)[]) {
    if (!Number.isInteger(o[k]) || (o[k] as number) < 0) throw new Error("WA_INGEST_RESPONSE_INVALID");
    out[k] = o[k] as number;
  }
  return out;
}
