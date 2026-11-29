import { authorizedSupplyCron } from "@/lib/supply/auth";
import { dispatchAqlTick } from "@/lib/mystery-shopper/quality-loop/cron-dispatch";

export const runtime = "nodejs";
export const maxDuration = 8; // cost bound: ≤ 8 s × 48/day (see docs/proposals/aql-cadence/COST.md)
export async function GET(request: Request) {
  if (!authorizedSupplyCron(request.headers.get("authorization"), process.env.CRON_SECRET))
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  const result = await dispatchAqlTick({ env: process.env, now: new Date(), fetch: (u, i) => fetch(u, i) });
  // Outcome and slot only; never the token or GitHub response bodies.
  console.log(JSON.stringify({ src: "aql-cron", ...result }));
  return Response.json(result, { status: result.outcome === "ERROR" ? 502 : 200 });
}
