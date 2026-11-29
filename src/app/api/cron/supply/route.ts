import { authorizedSupplyCron } from "@/lib/supply/auth";
import { supplyCronEnabled } from "@/lib/supply/supply-cron";

export const runtime = "nodejs";
export const maxDuration = 1; // literal; worst case ≤ USD 1/mes (docs/proposals/supply-cron/COST.md). Keep in sync with SUPPLY_CRON_MAX_DURATION_S.
export async function GET(request: Request) {
  if (!authorizedSupplyCron(request.headers.get("authorization"), process.env.CRON_SECRET))
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  // The enabled runner (monitor + optional resume + budget store) is a separate
  // module so the disabled cron bundle does not trace the render/TTS worker graph.
  const result = supplyCronEnabled(process.env)
    ? await (await import("@/lib/supply/supply-cron-run")).observeAndMaybeResume()
    : { outcome: "DISABLED" as const };
  console.log(JSON.stringify({ src: "supply-cron", outcome: result.outcome }));
  if (result.outcome === "DISABLED")
    return Response.json({ ok: true, outcome: "DISABLED", providers: 0, pendingAlerts: 0, resumed: 0 }, { status: 200 });
  if (result.outcome === "BUDGET_STOPPED")
    return Response.json({ ok: true, outcome: "BUDGET_STOPPED", month: result.month, spentUsd: result.spentUsd, budgetUsd: result.budgetUsd }, { status: 200 });
  if (result.outcome === "BUDGET_UNVERIFIED")
    return Response.json({ ok: false, outcome: "BUDGET_UNVERIFIED" }, { status: 503 });
  if (result.outcome === "ERROR")
    return Response.json({ ok: false, outcome: "ERROR", stage: result.stage }, { status: 503 });
  return Response.json({ ok: true, outcome: "OBSERVED", providers: result.providers, pendingAlerts: result.pendingAlerts, resumed: result.resumed }, { status: 200 });
}
