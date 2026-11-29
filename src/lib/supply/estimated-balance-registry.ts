/**
 * Owner-declared estimated balances for providers with no simple balance API
 * (OpenAI, Anthropic). Hans t1023u: every record has date, source, expiry;
 * updates are append-only; estimates are never presented as REAL or GREEN.
 * This module does not invent amounts and does not write production data
 * by itself — a caller must supply an explicit declaration.
 */
import { declaredPrepaidFreeCapacity } from "./declared-budget";

export const ESTIMATED_BALANCE_PROVIDERS = ["openai", "anthropic"] as const;
export type EstimatedBalanceProvider = (typeof ESTIMATED_BALANCE_PROVIDERS)[number];

export type EstimatedBalanceDeclaration = {
  provider: EstimatedBalanceProvider;
  amountUsd: number;
  /** ISO-8601 instant when the owner recorded the figure. */
  recordedAt: string;
  /** Provenance (invoice, provider dashboard, etc.). Required, non-empty. */
  source: string;
  /**
   * ISO-8601 instant after which the figure must not be used for capacity.
   * This is observation staleness (e.g. 24h), not the prepaid credit expiry.
   */
  expiresAt: string;
  /** Owner-stated auto-recharge switch. Optional; not used in the free-capacity formula. */
  autoRecharge?: boolean;
  /**
   * Calendar date or ISO instant of the prepaid credit's own expiry, recorded
   * separately from expiresAt. Optional. Subscription promotional credits must
   * not be included in amountUsd and are not stored here.
   */
  prepaidCreditExpiresAt?: string | null;
};

export type EstimatedBalanceView = {
  provider: EstimatedBalanceProvider;
  balanceApi: false;
  method: "owner_declared_prepaid_minus_ledger";
  reliability: "manual_entry";
  balanceStatus: "ESTIMATED";
  operationalLevel: "GRAY";
  amountUsd: number | null;
  recordedAt: string | null;
  source: string | null;
  expiresAt: string | null;
  autoRecharge: boolean | null;
  prepaidCreditExpiresAt: string | null;
  usable: boolean;
  expired: boolean;
  reason?: "MISSING" | "EXPIRED" | "INVALID_DECLARATION" | "PREPAID_CREDIT_EXPIRED";
  freeUsd: number | null;
};

const PROVIDERS = new Set<string>(ESTIMATED_BALANCE_PROVIDERS);

function finiteNonNegative(n: number): boolean {
  return Number.isFinite(n) && n >= 0 && n <= Number.MAX_SAFE_INTEGER;
}

function parseInstant(value: string): number | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Instant after which prepaid credit must not be treated as usable capacity.
 * A calendar date is inclusive of that day in America/Cancun (UTC-5, no DST):
 * unusable from 00:00 of the following day. A full instant expires at that instant.
 * This is independent of observation freshness (expiresAt).
 */
export function prepaidCreditUnusableFromMs(value: string): number | null {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const start = Date.parse(`${value}T00:00:00-05:00`);
    return Number.isFinite(start) ? start + 86_400_000 : null;
  }
  return parseInstant(value);
}

export function validateDeclaration(input: EstimatedBalanceDeclaration): string | null {
  if (!PROVIDERS.has(input.provider)) return "INVALID_DECLARATION";
  if (!finiteNonNegative(input.amountUsd)) return "INVALID_DECLARATION";
  if (typeof input.source !== "string" || input.source.trim() === "" || input.source.length > 200) return "INVALID_DECLARATION";
  const recorded = parseInstant(input.recordedAt);
  const expires = parseInstant(input.expiresAt);
  if (recorded === null || expires === null || expires <= recorded) return "INVALID_DECLARATION";
  if (input.prepaidCreditExpiresAt != null && input.prepaidCreditExpiresAt !== "") {
    // Accept a calendar date (YYYY-MM-DD) as the start of that date in UTC, or a full instant.
    const credit = parseInstant(
      /^\d{4}-\d{2}-\d{2}$/.test(input.prepaidCreditExpiresAt)
        ? `${input.prepaidCreditExpiresAt}T00:00:00Z`
        : input.prepaidCreditExpiresAt,
    );
    if (credit === null) return "INVALID_DECLARATION";
  }
  if (input.autoRecharge !== undefined && typeof input.autoRecharge !== "boolean") return "INVALID_DECLARATION";
  return null;
}

/** Append-only. Never mutates the previous history. Invalid input is rejected, not coerced. */
export function appendEstimatedBalance(
  history: readonly EstimatedBalanceDeclaration[],
  next: EstimatedBalanceDeclaration,
): { ok: true; history: EstimatedBalanceDeclaration[] } | { ok: false; reason: "INVALID_DECLARATION" } {
  if (validateDeclaration(next) !== null) return { ok: false, reason: "INVALID_DECLARATION" };
  const row: EstimatedBalanceDeclaration = { ...next, source: next.source.trim() };
  if (row.prepaidCreditExpiresAt === "") row.prepaidCreditExpiresAt = null;
  return { ok: true, history: [...history, row] };
}

export function latestDeclaration(
  history: readonly EstimatedBalanceDeclaration[],
  provider: EstimatedBalanceProvider,
): EstimatedBalanceDeclaration | null {
  const mine = history.filter((row) => row.provider === provider);
  return mine.length ? mine[mine.length - 1]! : null;
}

export function viewEstimatedBalance(input: {
  history: readonly EstimatedBalanceDeclaration[];
  provider: EstimatedBalanceProvider;
  nowMs: number;
  consumptionUsd?: number;
  commitmentsUsd?: number;
  reservationsUsd?: number;
}): EstimatedBalanceView {
  const base = {
    provider: input.provider,
    balanceApi: false as const,
    method: "owner_declared_prepaid_minus_ledger" as const,
    reliability: "manual_entry" as const,
    balanceStatus: "ESTIMATED" as const,
    operationalLevel: "GRAY" as const,
  };
  const latest = latestDeclaration(input.history, input.provider);
  if (!latest) {
    return { ...base, amountUsd: null, recordedAt: null, source: null, expiresAt: null, autoRecharge: null, prepaidCreditExpiresAt: null, usable: false, expired: false, reason: "MISSING", freeUsd: null };
  }
  if (validateDeclaration(latest) !== null) {
    return { ...base, amountUsd: null, recordedAt: latest.recordedAt, source: latest.source, expiresAt: latest.expiresAt, autoRecharge: latest.autoRecharge ?? null, prepaidCreditExpiresAt: latest.prepaidCreditExpiresAt ?? null, usable: false, expired: false, reason: "INVALID_DECLARATION", freeUsd: null };
  }
  const expires = Date.parse(latest.expiresAt);
  const expired = !Number.isFinite(input.nowMs) || input.nowMs >= expires;
  if (expired) {
    return { ...base, amountUsd: latest.amountUsd, recordedAt: latest.recordedAt, source: latest.source, expiresAt: latest.expiresAt, autoRecharge: latest.autoRecharge ?? null, prepaidCreditExpiresAt: latest.prepaidCreditExpiresAt ?? null, usable: false, expired: true, reason: "EXPIRED", freeUsd: null };
  }
  if (latest.prepaidCreditExpiresAt != null && latest.prepaidCreditExpiresAt !== "") {
    const creditFrom = prepaidCreditUnusableFromMs(latest.prepaidCreditExpiresAt);
    if (creditFrom !== null && input.nowMs >= creditFrom) {
      return { ...base, amountUsd: latest.amountUsd, recordedAt: latest.recordedAt, source: latest.source, expiresAt: latest.expiresAt, autoRecharge: latest.autoRecharge ?? null, prepaidCreditExpiresAt: latest.prepaidCreditExpiresAt, usable: false, expired: false, reason: "PREPAID_CREDIT_EXPIRED", freeUsd: null };
    }
  }
  const free = declaredPrepaidFreeCapacity({
    provider: input.provider,
    declaredPrepaidUsd: latest.amountUsd,
    consumptionUsd: input.consumptionUsd ?? 0,
    commitmentsUsd: input.commitmentsUsd ?? 0,
    reservationsUsd: input.reservationsUsd ?? 0,
  });
  return {
    ...base,
    amountUsd: latest.amountUsd,
    recordedAt: latest.recordedAt,
    source: latest.source,
    expiresAt: latest.expiresAt,
    autoRecharge: latest.autoRecharge ?? null,
    prepaidCreditExpiresAt: latest.prepaidCreditExpiresAt ?? null,
    usable: free.freeUsd !== null,
    expired: false,
    freeUsd: free.freeUsd,
  };
}
