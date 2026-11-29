/**
 * Cross-product PI ledger coverage for Resource Sentinel.
 *
 * A provider is "covered" only when every paid generation path for that
 * provider reserves and settles through pi_paid_operations and
 * pi_supply_job_reservations (or the current equivalent envelope). Until
 * then, sentinel-server must keep the provider in uncoveredProviders so
 * free capacity stays unknown — never GREEN without evidence.
 *
 * This registry is evidence, not a switch to flip coverage on. Changing a
 * status from gap → covered requires a test that enumerates the paid paths
 * and a production contract already applied (not merely prepared).
 */

export type LedgerCoverageStatus = "covered" | "gap";

export type ProviderLedgerCoverage = {
  provider: string;
  status: LedgerCoverageStatus;
  balanceApi: "yes" | "no";
  balanceMethod: string;
  gap?: string;
};

export const PROVIDER_LEDGER_COVERAGE: readonly ProviderLedgerCoverage[] = [
  {
    provider: "elevenlabs",
    status: "gap",
    balanceApi: "yes",
    balanceMethod: "GET ElevenLabs subscription (remaining credits); refreshable in monitorSupply",
    gap: "Audio Studio uncached TTS is blocked (AUDIO_WHOLE_JOB_SUPPLY): pi_reserve_job_supply is video_requests-only. Prepared contract supabase/migrations/20261127050646_audio_supply_authorization_contract.sql is not authorized for production. Long-form TTS already uses guardPaidCall; the audio path is not in the same envelope.",
  },
  {
    provider: "heygen",
    status: "gap",
    balanceApi: "yes",
    balanceMethod: "HeyGen remaining quota API; refreshable in monitorSupply",
    gap: "Avatar/video paths use guardPaidCall, but Video Podcast / audiovisual ledger is not certified as the shared PI reservation pool. Kept uncovered until that contract is verified in production.",
  },
  {
    provider: "anthropic",
    status: "gap",
    balanceApi: "no",
    balanceMethod: "No public simple balance API. Conservative path: owner-declared prepaid budget minus pi_paid_operations consumption, marked ESTIMATED / manual_entry. Never REAL, never GREEN without evidence. Amount must be declared by the owner — never invented.",
    gap: "Script generation uses guardPaidCall, but there is no verified live wallet, and a declared prepaid amount has not been authorized. Cross-product coverage stays unverified until the declared-budget (or equivalent) evidence exists.",
  },
  {
    provider: "openai",
    status: "gap",
    balanceApi: "no",
    balanceMethod: "No public simple balance API. Conservative path: owner-declared prepaid budget minus ledger consumption (capacity adapter already has a derived_from_ledger estimate from top-ups − consumed). Marked ESTIMATED. Never REAL, never GREEN without evidence. Amount must be declared by the owner — never invented.",
    gap: "derived_from_ledger is ESTIMATED only. No owner-declared prepaid figure is authorized in this change.",
  },
  {
    provider: "recraft",
    status: "gap",
    balanceApi: "yes",
    balanceMethod: "Shared fal.ai wallet via GET /v1/account/billing (FAL_ADMIN_KEY). One wallet covers recraft + flux; do not double-count.",
    gap: "Image generation for Reels goes through visual-resource-resolver / guardPaidCall, but the provider remains in the historical uncovered set until Audio/Podcast and OpenAI/Anthropic declared-budget evidence no longer force CROSS_PRODUCT_LEDGER_UNVERIFIED for the same jobs. Recraft+FLUX share one wallet; coverage is recorded once.",
  },
  {
    provider: "flux",
    status: "gap",
    balanceApi: "yes",
    balanceMethod: "Shared fal.ai wallet with recraft (same GET /v1/account/billing). Do not double-count.",
    gap: "Same as recraft: paid path uses guardPaidCall, but cross-product certification is not complete while sibling providers stay unverified on the same product jobs.",
  },
] as const;

export const CROSS_PRODUCT_UNCOVERED_PROVIDERS: readonly string[] = PROVIDER_LEDGER_COVERAGE
  .filter((row) => row.status === "gap")
  .map((row) => row.provider);

export function uncoveredProviders(): string[] {
  return [...CROSS_PRODUCT_UNCOVERED_PROVIDERS];
}
