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
    gap: "Audio Studio, Reels, avatar, Long Form and Podcast v1/v2 TTS reserve through the PI ledger (Audio contract installed in production: SENTINEL_PRODUCTION_EVIDENCE audioContract=PRESENT, 2-dic-2026). Podcast 3.0 studio TTS (podcast/v3/adapters.ts realTts) reserves in podcast_studio_operations under the same global/provider caps, concurrency and daily quota (podcast_studio_operations_cap + pi_supply_spend; cross-module-economics.sh 35/35) — an equivalent envelope whose production install is evidenced by studioContract/studioInSharedState (#402). Remaining gap: owner-only manual scripts (generate-music-library, elevenlabs-ab-test, voice-comparison, audio-studio/ab-v4-turbo) have no PI row (owner decision E).",
  },
  // HeyGen → covered (2-dic-2026), con las dos condiciones de la cabecera:
  //  1) prueba que enumera TODOS sus caminos de pago y su guarda: src/lib/supply/paid-paths.test.ts (avatar/pipeline.ts y
  //     create-avatar-ledger.ts con guardPaidCall + reserva del trabajo; Podcast 3.0 con paidOnce en podcast_studio_operations);
  //     ningún script paga a HeyGen sin ledger (heygen-owner-trial.ts usa runRenderJob, con reserva y guardPaidCall);
  //  2) contrato aplicado en producción: SENTINEL_PRODUCTION_EVIDENCE studioContract=PRESENT, studioInSharedState=PRESENT,
  //     heygenPolicyFunded=true (observador del despliegue bd77f45, run 46983077673).
  {
    provider: "heygen",
    status: "covered",
    balanceApi: "yes",
    balanceMethod: "HeyGen remaining quota API; refreshable in monitorSupply",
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
