import { createServiceClient } from "@/lib/supabase/service";
import { monitorSupply } from "@/lib/supply/monitor";
import { resumeSupplyQueue } from "@/lib/supply/queue";
import { runSupplyCron } from "@/lib/supply/supply-cron";
import { getRenderWorker } from "@/lib/worker";

/** Loaded only when SUPPLY_CRON_ENABLED === "true". Do not import from the cron route at the top level. */
export function observeAndMaybeResume() {
  const service = createServiceClient();
  return runSupplyCron({
    env: process.env,
    monitor: () => monitorSupply(service),
    resume: () => resumeSupplyQueue(service, input => getRenderWorker().trigger(input)),
  });
}
