import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { isReelProductionProfileId } from "@/lib/video/reel-profiles";

const BUCKET = "videos";
const SIGNED_URL_TTL_SECONDS = 3600;
const MOTION_STUDIO_SAMPLE_REQUEST_ID = "b6887980-0699-4470-bba0-a5b0f6fdf2fe";
const CINEMA_ULTRA_SAMPLE_PATH = "v7-cinematic-pilot/final/reel-v7-cinematic.mp4";

/**
 * Authenticated, read-only sample video redirect for the Reels commercial profile selector.
 * Reuses the real existing approved MP4s in the private `videos` bucket (USD 0.00, zero new renders).
 */
export async function GET(
  _request: Request,
  context: { params: Promise<{ profile: string }> },
) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "No autenticado" }, { status: 401 });
  }

  const { profile } = await context.params;
  if (!isReelProductionProfileId(profile)) {
    return NextResponse.json({ error: "Perfil de producción no válido" }, { status: 404 });
  }

  const service = createServiceClient();
  let storagePath = CINEMA_ULTRA_SAMPLE_PATH;

  if (profile === "motion_studio") {
    const { data: row } = await service
      .from("video_requests")
      .select("video_path")
      .eq("id", MOTION_STUDIO_SAMPLE_REQUEST_ID)
      .maybeSingle();
    storagePath = row?.video_path?.trim() || `${MOTION_STUDIO_SAMPLE_REQUEST_ID}/attempt-1/final.mp4`;
  }

  const { data: signed, error } = await service.storage
    .from(BUCKET)
    .createSignedUrl(storagePath, SIGNED_URL_TTL_SECONDS);

  if (error || !signed?.signedUrl) {
    return NextResponse.json(
      { error: "No se pudo preparar la muestra en este momento." },
      { status: 404 },
    );
  }

  return NextResponse.redirect(signed.signedUrl, {
    status: 302,
    headers: { "Cache-Control": "private, max-age=300" },
  });
}
