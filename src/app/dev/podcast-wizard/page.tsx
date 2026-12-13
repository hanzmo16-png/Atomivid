import { notFound } from "next/navigation";
import { PodcastWizard } from "@/app/dashboard/podcast/PodcastWizard";
import { voiceAvailability } from "@/lib/podcast/v3/spec";
import { getPricingConfig } from "@/lib/billing/pricing";
import { scriptDailyCapUsd } from "@/lib/podcast/v3/script-cost";
import { HARNESS_AVATARS, HARNESS_HOSTS, HARNESS_PROVIDERS, HARNESS_USER, HARNESS_VOICES } from "./fixtures";

/** Arnés visual del asistente de podcast (capturas antes/después): solo `next dev`, datos simulados. */
export default function PodcastWizardHarness() {
  if (process.env.NODE_ENV === "production") notFound();
  const p = getPricingConfig();
  const voices = voiceAvailability(HARNESS_VOICES, HARNESS_USER).map((v) => ({ ...v, gender: HARNESS_VOICES.find((x) => x.voiceId === v.voiceId)?.gender ?? null }));
  return (
    <main className="mx-auto w-full min-w-0 max-w-2xl p-3 sm:p-6">
      <h1 className="text-2xl font-bold text-ink">Podcast</h1>
      <PodcastWizard voices={voices} avatars={HARNESS_AVATARS} v2Enabled v3Enabled generationEnabled providers={HARNESS_PROVIDERS} hosts={HARNESS_HOSTS} heygen={null} scriptRates={{ inputUsdPer1M: p.scriptInputUsdPer1MTokens, outputUsdPer1M: p.scriptOutputUsdPer1MTokens, dailyCapUsd: scriptDailyCapUsd(process.env) }} />
    </main>
  );
}
