import { authorizedSupplyCron } from "@/lib/supply/auth";
import { createServiceClient } from "@/lib/supabase/service";
import { monitorSupply } from "@/lib/supply/monitor";
import { resumeSupplyQueue } from "@/lib/supply/queue";
import { runSupplyCron, SUPPLY_CRON_MAX_DURATION_S } from "@/lib/supply/supply-cron";
import { getRenderWorker } from "@/lib/worker";

export const runtime = "nodejs";
export const maxDuration = SUPPLY_CRON_MAX_DURATION_S; // cost bound: see docs/proposals/supply-cron/COST.md
export async function GET(request: Request) {
  if (!authorizedSupplyCron(request.headers.get("authorization"), process.env.CRON_SECRET))
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  const result = await runSupplyCron({
    env: process.env,
    monitor: () => monitorSupply(createServiceClient()),
    resume: () => resumeSupplyQueue(createServiceClient(), input => getRenderWorker().trigger(input)),
  });
  // Outcome only; never secrets, amounts, or provider payloads.
  console.log(JSON.stringify({ src: "supply-cron", outcome: result.outcome }));
  if (result.outcome === "DISABLED")
    return Response.json({ ok: true, outcome: "DISABLED", providers: 0, pendingAlerts: 0, resumed: 0 }, { status: 200 });
  if (result.outcome === "ERROR")
    return Response.json({ ok: false, outcome: "ERROR", stage: result.stage }, { status: 503 });
  return Response.json({ ok: true, outcome: "OBSERVED", providers: result.providers, pendingAlerts: result.pendingAlerts, resumed: result.resumed }, { status: 200 });
}
