/**
 * Conservative free-capacity from an owner-declared prepaid budget.
 * Used only for providers with no simple balance API (OpenAI, Anthropic).
 * Never invents the declared amount. Never returns REAL or GREEN.
 */
export type DeclaredBudgetInput = {
  provider: "openai" | "anthropic";
  /** Owner-declared prepaid USD already paid. Must be a finite number supplied by the owner — never defaulted. */
  declaredPrepaidUsd: number;
  consumptionUsd: number;
  commitmentsUsd: number;
  reservationsUsd: number;
};

export type DeclaredBudgetResult =
  | {
      provider: "openai" | "anthropic";
      balanceApi: false;
      method: "owner_declared_prepaid_minus_ledger";
      reliability: "manual_entry";
      balanceStatus: "ESTIMATED";
      operationalLevel: "GRAY";
      declaredPrepaidUsd: number;
      consumptionUsd: number;
      commitmentsUsd: number;
      reservationsUsd: number;
      freeUsd: number;
    }
  | {
      provider: "openai" | "anthropic";
      balanceApi: false;
      method: "owner_declared_prepaid_minus_ledger";
      reliability: "manual_entry";
      balanceStatus: "ESTIMATED";
      operationalLevel: "GRAY";
      freeUsd: null;
      reason: "DECLARED_BUDGET_INPUT_INVALID";
    };

const PROVIDERS = new Set(["openai", "anthropic"]);

function finiteNonNegative(n: number): boolean {
  return Number.isFinite(n) && n >= 0 && n <= Number.MAX_SAFE_INTEGER;
}

export function declaredPrepaidFreeCapacity(input: DeclaredBudgetInput): DeclaredBudgetResult {
  const valid =
    PROVIDERS.has(input.provider)
    && finiteNonNegative(input.declaredPrepaidUsd)
    && finiteNonNegative(input.consumptionUsd)
    && finiteNonNegative(input.commitmentsUsd)
    && finiteNonNegative(input.reservationsUsd);
  if (!valid) {
    return {
      provider: PROVIDERS.has(input.provider) ? input.provider : "openai",
      balanceApi: false,
      method: "owner_declared_prepaid_minus_ledger",
      reliability: "manual_entry",
      balanceStatus: "ESTIMATED",
      operationalLevel: "GRAY",
      freeUsd: null,
      reason: "DECLARED_BUDGET_INPUT_INVALID",
    };
  }
  const freeUsd = input.declaredPrepaidUsd - input.consumptionUsd - input.commitmentsUsd - input.reservationsUsd;
  if (!Number.isFinite(freeUsd)) {
    return {
      provider: input.provider,
      balanceApi: false,
      method: "owner_declared_prepaid_minus_ledger",
      reliability: "manual_entry",
      balanceStatus: "ESTIMATED",
      operationalLevel: "GRAY",
      freeUsd: null,
      reason: "DECLARED_BUDGET_INPUT_INVALID",
    };
  }
  return {
    provider: input.provider,
    balanceApi: false,
    method: "owner_declared_prepaid_minus_ledger",
    reliability: "manual_entry",
    balanceStatus: "ESTIMATED",
    operationalLevel: "GRAY",
    declaredPrepaidUsd: input.declaredPrepaidUsd,
    consumptionUsd: input.consumptionUsd,
    commitmentsUsd: input.commitmentsUsd,
    reservationsUsd: input.reservationsUsd,
    freeUsd,
  };
}
