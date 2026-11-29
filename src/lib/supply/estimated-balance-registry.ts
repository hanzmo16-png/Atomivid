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
  /** ISO-8601 instant after which the figure must not be used. Must be after recordedAt. */
  expiresAt: string;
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
  usable: boolean;
  expired: boolean;
  reason?: "MISSING" | "EXPIRED" | "INVALID_DECLARATION";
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

export function validateDeclaration(input: EstimatedBalanceDeclaration): string | null {
  if (!PROVIDERS.has(input.provider)) return "INVALID_DECLARATION";
  if (!finiteNonNegative(input.amountUsd)) return "INVALID_DECLARATION";
  if (typeof input.source !== "string" || input.source.trim() === "" || input.source.length > 200) return "INVALID_DECLARATION";
  const recorded = parseInstant(input.recordedAt);
  const expires = parseInstant(input.expiresAt);
  if (recorded === null || expires === null || expires <= recorded) return "INVALID_DECLARATION";
  return null;
}

/** Append-only. Never mutates the previous history. Invalid input is rejected, not coerced. */
export function appendEstimatedBalance(
  history: readonly EstimatedBalanceDeclaration[],
  next: EstimatedBalanceDeclaration,
): { ok: true; history: EstimatedBalanceDeclaration[] } | { ok: false; reason: "INVALID_DECLARATION" } {
  if (validateDeclaration(next) !== null) return { ok: false, reason: "INVALID_DECLARATION" };
  return { ok: true, history: [...history, { ...next, source: next.source.trim() }] };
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
    return { ...base, amountUsd: null, recordedAt: null, source: null, expiresAt: null, usable: false, expired: false, reason: "MISSING", freeUsd: null };
  }
  if (validateDeclaration(latest) !== null) {
    return { ...base, amountUsd: null, recordedAt: latest.recordedAt, source: latest.source, expiresAt: latest.expiresAt, usable: false, expired: false, reason: "INVALID_DECLARATION", freeUsd: null };
  }
  const expires = Date.parse(latest.expiresAt);
  const expired = !Number.isFinite(input.nowMs) || input.nowMs >= expires;
  if (expired) {
    return { ...base, amountUsd: latest.amountUsd, recordedAt: latest.recordedAt, source: latest.source, expiresAt: latest.expiresAt, usable: false, expired: true, reason: "EXPIRED", freeUsd: null };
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
    usable: free.freeUsd !== null,
    expired: false,
    freeUsd: free.freeUsd,
  };
}
