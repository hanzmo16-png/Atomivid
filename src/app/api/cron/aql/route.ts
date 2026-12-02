import { authorizedSupplyCron } from "@/lib/supply/auth";

export const runtime = "nodejs";
export const maxDuration = 8;
/** Retired authority: even an already queued Vercel tick cannot dispatch a second clock. */
export async function GET(request: Request) {
  if (!authorizedSupplyCron(request.headers.get("authorization"), process.env.CRON_SECRET))
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  return Response.json({ outcome: "RETIRED", authority: "github-actions-schedule" }, { status: 410, headers: { "Cache-Control": "no-store" } });
}
