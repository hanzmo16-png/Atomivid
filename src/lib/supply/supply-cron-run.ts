import { createServiceClient } from "@/lib/supabase/service";
import { monitorSupply } from "@/lib/supply/monitor";
import { supabaseCronBudgetStore } from "@/lib/supply/cron-budget-store";
import { runSupplyCron } from "@/lib/supply/supply-cron";

/** Loaded only when SUPPLY_CRON_ENABLED === "true". Do not import from the cron route at the top level. */
export function observeAndMaybeResume() {
  const service = createServiceClient();
  return runSupplyCron({
    env: process.env,
    budget: supabaseCronBudgetStore(service),
    monitor: () => monitorSupply(service),
    // runSupplyCron invokes this only after budget admission + observation and the explicit resume flag.
    // Keep the paid worker/inline render graph out of every observation-only or refused tick.
    resume: async () => {
      const [{ resumeSupplyQueue }, { getRenderWorker }] = await Promise.all([
        import("@/lib/supply/queue"), import("@/lib/worker"),
      ]);
      return resumeSupplyQueue(service, input => getRenderWorker().trigger(input));
    },
  });
}
