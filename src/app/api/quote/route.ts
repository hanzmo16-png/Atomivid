import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import {
  COMMERCIAL_VISUAL_PRODUCTS,
  estimateUniversalQuote,
  isQualityProfileId,
  type CommercialVisualProductId,
} from "@/lib/video/quality-profiles";

/**
 * Authoritative server-side quote API (`POST /api/quote`).
 *
 * SECURITY:
 * - Requires authenticated session.
 * - NEVER trusts price, credits, or COGS fields sent by the browser.
 * - Computes quote deterministically from `estimateUniversalQuote()` and returns
 *   a canonical SHA-256 `quoteHash` for immutable persistence on confirmation.
 */
export async function POST(request: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "No autenticado" }, { status: 401 });
  }

  const body = (await request.json().catch(() => ({}))) as {
    product?: unknown;
    profileId?: unknown;
    durationSeconds?: unknown;
    presenterMinutes?: unknown;
  };

  if (
    typeof body.product !== "string" ||
    !(COMMERCIAL_VISUAL_PRODUCTS as readonly string[]).includes(body.product)
  ) {
    return NextResponse.json({ error: "Producto no válido" }, { status: 400 });
  }
  if (!isQualityProfileId(body.profileId)) {
    return NextResponse.json({ error: "Perfil de calidad no válido" }, { status: 400 });
  }

  const durationSeconds = Number(body.durationSeconds);
  if (!Number.isFinite(durationSeconds) || durationSeconds < 15 || durationSeconds > 3600) {
    return NextResponse.json({ error: "Duración fuera de rango (15–3600s)" }, { status: 400 });
  }

  const presenterMinutes = body.presenterMinutes === undefined ? undefined : Number(body.presenterMinutes);
  if (presenterMinutes !== undefined && (!Number.isFinite(presenterMinutes) || presenterMinutes < 0)) {
    return NextResponse.json({ error: "Minutos de presentador no válidos" }, { status: 400 });
  }

  const quote = estimateUniversalQuote({
    product: body.product as CommercialVisualProductId,
    profileId: body.profileId,
    durationSeconds,
    presenterMinutes,
  });

  const canonical = JSON.stringify({
    product: quote.product,
    profileId: quote.profileId,
    durationSeconds: quote.durationSeconds,
    presenterMinutes: quote.presenterMinutes,
    proposedCredits: quote.proposedCredits,
    safeCostUsd: quote.safeCostUsd,
    suggestedMinRetailUsd: quote.suggestedMinRetailUsd,
  });
  const quoteHash = createHash("sha256").update(canonical).digest("hex");

  return NextResponse.json({
    quote,
    quoteHash,
    issuedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
    authority: "server",
    liveBillingEnabled: false,
  });
}
