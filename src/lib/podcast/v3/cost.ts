/**
 * Podcast 3.0 — costos: estimación previa desglosada (voz, avatar, imágenes, video, render), presupuesto máximo por
 * episodio, bloqueo de cargos no autorizados, deduplicación por clave de idempotencia, registro del costo real,
 * reintentos sin doble cobro y liberación de reservas de operaciones fallidas no entregadas.
 * Tarifas: las del código (getPricingConfig, estimateHeygenCost, RECRAFT_USD_PER_IMAGE); Pexels gratis.
 */
import { createHash } from "node:crypto";
import { getPricingConfig } from "@/lib/billing/pricing";
import { estimateHeygenCost } from "@/lib/providers/avatar/heygen";
import { RECRAFT_USD_PER_IMAGE } from "@/lib/providers/image/recraft";
import { ceilLedgerUsd } from "@/lib/supply/anthropic-cost";
import type { EditorialPlan } from "./editorial";

export type CostLine = { concept: "voz" | "avatar" | "imagenes" | "verificacion" | "video" | "render"; detail: string; usd: number; provider: string };
/** Tarifas usadas en la estimación: se guardan con el episodio y el worker reserva con ESTAS (una sola fuente). */
export type EstimateRates = { voiceUsdPer1kChars: number; avatarUsdPerSecond: number; renderUsdPerMinute: number };
export type CostEstimate = { lines: CostLine[]; totalUsd: number; assumptions: string[]; rates: EstimateRates };
const r4 = (n: number) => Math.round(n * 1e4) / 1e4;

export function estimateEpisodeCost(input: {
  ttsChars: number; plan: EditorialPlan; recreationImages: number; aiVideoSeconds?: number; renderMinutesFactor?: number; episodeSeconds: number;
  avatarCreations?: number; pricing?: ReturnType<typeof getPricingConfig>;
  /** Solo audio: no hay planos ni MP4 (el runner solo mezcla y masteriza). */
  audioOnly?: boolean;
  /** Ilustraciones generadas (Recraft): una por plano de imagen, el estilo del episodio y un margen de regeneraciones. */
  illustrations?: { count: number; usdPerImage: number; styleUsd: number; retries: number };
  /** Director visual (Anthropic): descripción de las imágenes y verificación de cada imagen generada. */
  director?: { briefUsd: number; verifyUsd: number; verifyBatchUsd?: number };
}): CostEstimate {
  const p = input.pricing ?? getPricingConfig();
  const lines: CostLine[] = [];
  const voz = input.ttsChars > 0 ? ceilLedgerUsd(input.ttsChars / 1000 * p.elevenLabsUsdPer1kChars) : 0;
  lines.push({ concept: "voz", detail: `${input.ttsChars.toLocaleString("es-MX")} caracteres a USD ${p.elevenLabsUsdPer1kChars}/1K`, usd: voz, provider: "ElevenLabs" });
  // HeyGen cobra por clip generado (redondeo a centavo por clip): se suma por aparición, no por segundos totales.
  const clips = input.plan.shots.filter((s) => s.kind === "avatar_a" || s.kind === "avatar_b" || s.kind === "two_shot" || s.kind === "over_shoulder");
  let avatar = 0, avatarSecs = 0;
  for (const s of clips) { const d = s.end - s.start; avatar += estimateHeygenCost(Math.max(1, d)); avatarSecs += d; }
  // Visible ≠ facturable: en un plano compartido el oyente es una foto fija (se ve, no se cobra).
  const visible = Math.round((input.plan.avatarVisibleSeconds ?? avatarSecs));
  lines.push({ concept: "avatar", detail: `${clips.length} clips (llamadas a HeyGen) · ${Math.round(avatarSecs)} s facturables${visible > Math.round(avatarSecs) ? ` · ${visible} s visibles (el oyente del plano compartido no se cobra)` : ""} (HeyGen Avatar IV foto, ~USD 0.0385/s)${input.avatarCreations ? ` · ${input.avatarCreations} avatar(es) nuevos desde foto (sin costo de subida)` : ""}`, usd: r4(avatar), provider: "HeyGen" });
  const il = input.illustrations;
  if (il) {
    const n = il.count + il.retries;
    lines.push({ concept: "imagenes", detail: `${il.count} ilustraciones Recraft a USD ${il.usdPerImage} (+ estilo del episodio USD ${il.styleUsd}; margen de ${il.retries} regeneraciones si una imagen no pasa la verificación)`,
      usd: r4(n * il.usdPerImage + (il.count > 0 ? il.styleUsd : 0)), provider: "Recraft" });
    if (input.director && il.count > 0) {
      const usd = r4(input.director.briefUsd + 2 * (input.director.verifyBatchUsd ?? 0) + n * input.director.verifyUsd);
      lines.push({ concept: "verificacion", detail: `Verificación visual de cada imagen generada (${n} comprobaciones${usd === 0 ? ", modelo local en el generador, sin costo" : ""})`, usd, provider: usd === 0 ? "Verificación local" : "Anthropic" });
    }
  } else {
    const imgs = input.plan.shots.filter((s) => s.kind === "imagen" || s.kind === "archivo").length;
    const rec = input.recreationImages * RECRAFT_USD_PER_IMAGE;
    lines.push({ concept: "imagenes", detail: `${imgs} fotos de archivo · ${input.recreationImages} recreaciones a USD ${RECRAFT_USD_PER_IMAGE}`, usd: r4(rec), provider: "Recraft" });
  }
  lines.push({ concept: "video", detail: input.audioOnly ? "Solo audio: no se genera video" : input.aiVideoSeconds ? `${input.aiVideoSeconds} s de video generativo` : "Sin video generativo (planos compuestos con FFmpeg)", usd: 0, provider: "—" });
  const renderMin = Math.ceil(input.episodeSeconds / 60 * (input.renderMinutesFactor ?? 1.5)) + 3;
  lines.push({ concept: "render", detail: `~${renderMin} min de runner (GitHub Actions) a USD ${p.renderUsdPerMinute}/min`, usd: r4(renderMin * p.renderUsdPerMinute), provider: "GitHub Actions" });
  return { lines, totalUsd: r4(lines.reduce((s, l) => s + l.usd, 0)), rates: { voiceUsdPer1kChars: p.elevenLabsUsdPer1kChars, avatarUsdPerSecond: 0.0385, renderUsdPerMinute: p.renderUsdPerMinute }, assumptions: [
    "Voz: tarifa de PRICING_ELEVENLABS_USD_PER_1K_CHARS (o 0,10 por defecto).",
    "Avatar: tarifa observada de HeyGen Avatar IV con foto (estimateHeygenCost), un clip por aparición (en two-shot/sobre el hombro solo habla uno; el otro es un fotograma fijo, sin costo).",
    "Imágenes: ilustraciones de Recraft generadas para el contenido de cada turno y verificadas una a una; si una no muestra lo pedido se regenera una vez y, si tampoco, se usa una tarjeta con la idea del turno (nunca una foto ajena).",
    "Render: duración × 1,5 + 3 min de preparación; minutos gratuitos de Actions no descontados.",
  ] };
}

/** Clave de idempotencia por operación de proveedor: misma entrada → misma clave (dedupe y caché). */
export function opKey(parts: { owner: string; episode: string; provider: string; op: string; payload: unknown }): string {
  return createHash("sha256").update(JSON.stringify([parts.owner, parts.episode, parts.provider, parts.op, parts.payload])).digest("hex");
}

export type LedgerState = "reserved" | "settled" | "released" | "uncertain";
export type LedgerRow = { key: string; owner: string; episode: string; provider: string; op: string; state: LedgerState; reserved_usd: number; actual_usd: number | null; result?: string };
export interface StudioLedger { get(key: string): Promise<LedgerRow | undefined>; put(row: LedgerRow): Promise<void>; byEpisode(episode: string): Promise<LedgerRow[]> }

export class MemoryLedger implements StudioLedger {
  rows = new Map<string, LedgerRow>();
  async get(k: string) { const r = this.rows.get(k); return r ? { ...r } : undefined; }
  async put(r: LedgerRow) { this.rows.set(r.key, { ...r }); }
  async byEpisode(e: string) { return [...this.rows.values()].filter((r) => r.episode === e).map((r) => ({ ...r })); }
}

export class BudgetExceededError extends Error { constructor(public needed: number, public remaining: number) { super(`Presupuesto del episodio insuficiente: se necesitan USD ${needed.toFixed(4)} y quedan USD ${remaining.toFixed(4)}. No se hizo ningún cargo.`); this.name = "BudgetExceededError"; } }
export class UnauthorizedChargeError extends Error { constructor() { super("La generación no está autorizada: confirma el costo estimado antes de generar."); this.name = "UnauthorizedChargeError"; } }
export class UncertainChargeError extends Error { constructor(key: string) { super(`Cobro incierto pendiente de conciliar (${key.slice(0, 12)}…): no se reintenta para no cobrar dos veces.`); this.name = "UncertainChargeError"; } }
/** Error del proveedor del que se SABE que no hubo cargo (rechazo antes de aceptar el trabajo): la reserva se libera. */
export class ProviderRejectedError extends Error { constructor(m: string) { super(m); this.name = "ProviderRejectedError"; } }

/** Comprometido = reservado + liquidado + incierto (lo liberado no cuenta). */
export async function committedUsd(ledger: StudioLedger, episode: string): Promise<number> {
  return r4((await ledger.byEpisode(episode)).reduce((s, r) => s + (r.state === "released" ? 0 : r.state === "settled" ? (r.actual_usd ?? r.reserved_usd) : r.reserved_usd), 0));
}

/**
 * Comprobante de una operación de pago ya reservada en el libro: el episodio (proyecto), la autorización duradera del
 * dueño (`authorized_at` del episodio, fijada al confirmar el presupuesto) y la clave de la reserva (transacción). Un
 * adaptador de pago real lo verifica contra la base ANTES de llamar al proveedor: sin comprobante válido no hay llamada.
 */
export type SpendTicket = { projectId: string; ownerId: string; provider: string; authorizationRef: string | null; transactionId: string };

/**
 * Ejecuta una operación de pago UNA vez por clave:
 *  - liquidada → devuelve el resultado guardado (reintento sin cobro);
 *  - reservada/incierta → bloquea (no se repite un cargo dudoso);
 *  - liberada (falló sin cargo) → puede reintentarse;
 *  - sin autorización o sin presupuesto → no llama al proveedor.
 */
export async function paidOnce<T extends { result: string; actualUsd: number }>(ledger: StudioLedger, req: { key: string; owner: string; episode: string; provider: string; op: string; usd: number; budgetUsd: number; authorized: boolean; authorizationRef?: string | null }, call: (ticket: SpendTicket) => Promise<T>): Promise<{ result: string; reused: boolean; usd: number }> {
  if (!req.authorized) throw new UnauthorizedChargeError();
  const prev = await ledger.get(req.key);
  if (prev && prev.owner !== req.owner) throw new Error("ACCESO_DENEGADO");
  if (prev?.state === "settled" && prev.result) return { result: prev.result, reused: true, usd: 0 };
  if (prev && (prev.state === "reserved" || prev.state === "uncertain")) throw new UncertainChargeError(req.key);
  const remaining = r4(req.budgetUsd - await committedUsd(ledger, req.episode));
  if (req.usd > remaining + 1e-9) throw new BudgetExceededError(req.usd, remaining);
  const base = { key: req.key, owner: req.owner, episode: req.episode, provider: req.provider, op: req.op, reserved_usd: req.usd };
  await ledger.put({ ...base, state: "reserved", actual_usd: null });
  try {
    const out = await call({ projectId: req.episode, ownerId: req.owner, provider: req.provider, authorizationRef: req.authorizationRef ?? null, transactionId: req.key });
    await ledger.put({ ...base, state: "settled", actual_usd: out.actualUsd, result: out.result });
    return { result: out.result, reused: false, usd: out.actualUsd };
  } catch (e) {
    // Rechazo previo a la aceptación del trabajo → sin cargo: se libera. Cualquier otro error → incierto (se concilia).
    await ledger.put({ ...base, state: e instanceof ProviderRejectedError ? "released" : "uncertain", actual_usd: e instanceof ProviderRejectedError ? 0 : null });
    throw e;
  }
}

/** Al fallar la entrega del episodio. `paidOnce` es secuencial y siempre deja su fila en settled/released/uncertain,
 * así que una fila todavía «reserved» aquí significa que el cobro es dudoso: el proveedor pudo cobrar y falló la
 * escritura del libro, o un intento anterior murió en plena llamada (timeout/OOM) y este reintento la encontró.
 * Liberarla a 0 permitía volver a pagar (doble cargo) y la sacaba de los topes compartidos (pi_supply_spend). Se marca
 * «uncertain»: sigue contando y bloquea el reintento de esa operación hasta conciliarla, como mark-failed (api.ts).
 * Lo liquidado queda como gasto real del proveedor. Devuelve cuántas filas quedaron inciertas. */
export async function markUndeliveredUncertain(ledger: StudioLedger, episode: string): Promise<number> {
  let n = 0;
  for (const r of await ledger.byEpisode(episode)) if (r.state === "reserved") { await ledger.put({ ...r, state: "uncertain", actual_usd: null }); n++; }
  return n;
}
