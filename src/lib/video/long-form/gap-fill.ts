/**
 * Explicit, single-request, owner-authorized Recraft V4 gap fill for Long Form.
 *
 * When Pexels/archive cannot supply a pertinent unique image for an UNVERIFIED,
 * recreation-eligible scene (never IDENTITY, EVIDENCE, or schematic), this lets
 * the worker generate a cohesive Recraft V4 illustration instead of degrading the
 * documentary to text cards.
 *
 * Security & budget invariants:
 * - Strictly scoped to ONE request UUID via `LONG_FORM_RECRAFT_GAP_FILL`
 *   ("<uuid>:<maxExtraImages>:<maxTotalUsd>"). Never widens global caps or any
 *   other request.
 * - Never touches or overwrites `request-budget.json` or `production-budget.json`;
 *   its own write-ahead counter lives at `${requestId}/state/gap-fill-budget.json`.
 * - Every call still goes through `guardPaidCall` (`pi_paid_operations`), durable
 *   shot caching (`reuseCompleted`), QC checks, and the hard `maxTotalUsd` ceiling
 *   (including external bootstrap spend and the full render ceiling).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { MAX_SCOPED_REQUEST_BUDGET_USD } from "./cost";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STYLE_ID_RE = /^[A-Za-z0-9-]{8,64}$/;
const MAX_ALLOWED_EXTRA_IMAGES = 250;

export type ScopedGapFillConfig = {
  requestId: string;
  maxExtraImages: number;
  maxTotalUsd: number;
  /** Non-ledger spend already incurred for this request (e.g. Recraft style bootstrap + sample checks). */
  externalFixedUsd: number;
  /** Optional replacement full-bleed Recraft style_id used strictly for gap-fill shots (never mutates DB trigger column). */
  styleId?: string;
};

/**
 * Parses `LONG_FORM_RECRAFT_GAP_FILL`:
 *   "<uuid>:<maxExtraImages>:<maxTotalUsd>[:<externalFixedUsd>[:<styleId>]]"
 * Comma/semicolon separated for multiple independent requests.
 */
export function parseScopedGapFill(
  raw: string | undefined,
  requestId: string | undefined,
): ScopedGapFillConfig | null {
  if (!raw || !requestId || !UUID_RE.test(requestId.trim())) return null;
  const target = requestId.trim().toLowerCase();
  for (const entry of raw.split(/[;,]/)) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const match = trimmed.match(
      /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\s*[:=]\s*(\d+)\s*:\s*(\d+(?:\.\d+)?)(?:\s*:\s*(\d+(?:\.\d+)?)(?:\s*:\s*([A-Za-z0-9-]{8,64}))?)?$/i,
    );
    if (!match) continue;
    if (match[1].toLowerCase() !== target) continue;
    const maxExtraImages = Number(match[2]);
    const maxTotalUsd = Number(match[3]);
    const externalFixedUsd = match[4] !== undefined ? Number(match[4]) : 0;
    const styleId = match[5] && STYLE_ID_RE.test(match[5]) ? match[5] : undefined;
    if (
      Number.isInteger(maxExtraImages) &&
      maxExtraImages > 0 &&
      maxExtraImages <= MAX_ALLOWED_EXTRA_IMAGES &&
      Number.isFinite(maxTotalUsd) &&
      maxTotalUsd > 0 &&
      maxTotalUsd <= MAX_SCOPED_REQUEST_BUDGET_USD &&
      Number.isFinite(externalFixedUsd) &&
      externalFixedUsd >= 0 &&
      externalFixedUsd < maxTotalUsd
    ) {
      return { requestId: target, maxExtraImages, maxTotalUsd, externalFixedUsd, ...(styleId ? { styleId } : {}) };
    }
  }
  return null;
}

export type GapFillState = {
  version: 1;
  requestId: string;
  maxExtraImages: number;
  maxTotalUsd: number;
  styleId?: string;
  /** Shot IDs of legacy V1 oval ai_image records explicitly scheduled for replacement with styleId. */
  replaceShotIds?: string[];
  reservedShotIds: string[];
  updatedAtIso: string;
};

export interface GapFillStore {
  load(): Promise<GapFillState | null>;
  save(state: GapFillState): Promise<void>;
}

export function gapFillBudgetPath(requestId: string): string {
  return `${requestId}/state/gap-fill-budget.json`;
}

export function supabaseGapFillStore(supabase: SupabaseClient, requestId: string, bucket = "videos"): GapFillStore {
  const path = gapFillBudgetPath(requestId);
  return {
    async load() {
      const { data, error } = await supabase.storage.from(bucket).download(path);
      if (error || !data) return null;
      const text = await data.text();
      return text ? (JSON.parse(text) as GapFillState) : null;
    },
    async save(state) {
      const { error } = await supabase.storage
        .from(bucket)
        .upload(path, Buffer.from(JSON.stringify(state, null, 2)), {
          contentType: "application/json",
          cacheControl: "0",
          upsert: true,
        });
      if (error) throw new Error(`No se pudo guardar el presupuesto de respaldo IA ("${path}"): ${error.message}`);
    },
  };
}

export function memoryGapFillStore(initial: GapFillState | null = null): GapFillStore & { current(): GapFillState | null } {
  let state = initial ? structuredClone(initial) : null;
  return {
    async load() { return state ? structuredClone(state) : null; },
    async save(next) { state = structuredClone(next); },
    current() { return state ? structuredClone(state) : null; },
  };
}

export class GapFillBudget {
  private constructor(
    private readonly store: GapFillStore,
    private state: GapFillState,
  ) {}

  static async open(store: GapFillStore, config: ScopedGapFillConfig): Promise<GapFillBudget> {
    const existing = await store.load();
    const now = new Date().toISOString();
    const state: GapFillState = existing && existing.requestId === config.requestId
      ? {
          ...existing,
          maxExtraImages: Math.min(existing.maxExtraImages, config.maxExtraImages),
          maxTotalUsd: Math.min(existing.maxTotalUsd, config.maxTotalUsd),
          ...(existing.styleId || config.styleId ? { styleId: existing.styleId ?? config.styleId } : {}),
          updatedAtIso: now,
        }
      : {
          version: 1,
          requestId: config.requestId,
          maxExtraImages: config.maxExtraImages,
          maxTotalUsd: config.maxTotalUsd,
          ...(config.styleId ? { styleId: config.styleId } : {}),
          reservedShotIds: [],
          updatedAtIso: now,
        };
    await store.save(state);
    return new GapFillBudget(store, state);
  }

  get styleId(): string | undefined {
    return this.state.styleId;
  }

  shouldReplace(shotId: string): boolean {
    return Boolean(this.state.replaceShotIds?.includes(shotId));
  }

  async setReplaceShotIds(shotIds: string[]): Promise<void> {
    const merged = [...new Set([...(this.state.replaceShotIds ?? []), ...shotIds])];
    if (merged.length === (this.state.replaceShotIds?.length ?? 0)) return;
    this.state = {
      ...this.state,
      replaceShotIds: merged,
      updatedAtIso: new Date().toISOString(),
    };
    await this.store.save(this.state);
  }

  snapshot(): GapFillState {
    return structuredClone(this.state);
  }

  async reserve(shotId: string): Promise<boolean> {
    if (this.state.reservedShotIds.includes(shotId)) return true;
    if (this.state.reservedShotIds.length >= this.state.maxExtraImages) return false;
    this.state = {
      ...this.state,
      reservedShotIds: [...this.state.reservedShotIds, shotId],
      updatedAtIso: new Date().toISOString(),
    };
    await this.store.save(this.state);
    return true;
  }

  /** Only for provably zero-charge refusals. */
  async release(shotId: string): Promise<void> {
    if (!this.state.reservedShotIds.includes(shotId)) return;
    this.state = {
      ...this.state,
      reservedShotIds: this.state.reservedShotIds.filter((id) => id !== shotId),
      updatedAtIso: new Date().toISOString(),
    };
    await this.store.save(this.state);
  }
}

/** True when an image exhibits the CMB-style black-corner oval frame (proven 40/50 in run 51435231750). */
export async function isOvalFramedImage(buffer: Buffer): Promise<boolean> {
  const sharp = (await import("sharp")).default;
  const rgb = await sharp(buffer).resize(32, 18, { fit: "fill" }).removeAlpha().raw().toBuffer();
  const lum = (x: number, y: number) => {
    const idx = (y * 32 + x) * 3;
    return (rgb[idx] + rgb[idx + 1] + rgb[idx + 2]) / 3;
  };
  const cornerMean = (lum(0, 0) + lum(31, 0) + lum(0, 17) + lum(31, 17)) / 4;
  const centerMean = (lum(15, 8) + lum(16, 8) + lum(15, 9) + lum(16, 9)) / 4;
  return cornerMean < 20 && centerMean > 80;
}
