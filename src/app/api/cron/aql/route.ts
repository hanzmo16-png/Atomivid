import { authorizedSupplyCron } from "@/lib/supply/auth";
import { dispatchAqlTick } from "@/lib/mystery-shopper/quality-loop/cron-dispatch";

export const runtime = "nodejs";
export const maxDuration = 15;
export async function GET(request: Request) {
  if (!authorizedSupplyCron(request.headers.get("authorization"), process.env.CRON_SECRET))
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  const result = await dispatchAqlTick({ env: process.env, now: new Date(), fetch: (u, i) => fetch(u, i) });
  // Outcome and slot only; never the token or GitHub response bodies.
  return Response.json(result, { status: result.outcome === "ERROR" ? 502 : 200 });
}
