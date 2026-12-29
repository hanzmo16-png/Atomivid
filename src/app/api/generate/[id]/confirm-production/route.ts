import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { confirmLongFormProduction } from "@/lib/video/long-form/confirm-production";
import { canAccessLongFormBeta } from "@/lib/video/long-form/private-access";
import { cinematicV6Enabled } from "@/lib/video/long-form/cinematic-v6-access";
import { generateDiagnosticId, logRenderError } from "@/lib/video/render-error";
import { recraftAllowedFor } from "@/lib/video/recraft-access";
import { randomUUID } from "node:crypto";
import { parseRecraftSelection, type ReelRecraftStyle } from "@/lib/video/recraft-reel";
import { storeRecraftReferences } from "@/lib/video/recraft-reel-server";
import { resolveReelVoiceSelection } from "@/lib/video/reel-voices-server";
import { fluxBlockedMessage, fluxProductionBlocker, recraftBlockedMessage, recraftProductionBlocker } from "@/lib/video/long-form/recraft-readiness";
import { fluxAllowedFor } from "@/lib/video/flux-images";

/**
 * Paso 9/10 del contrato de Long Form: fija el plan confirmado (ver
 * confirm-production.ts). Deliberadamente NO dispara el render — el
 * cliente llama a /render solo si esto responde 200, y cada paso conserva
 * su propia guarda atómica.
 *
 * Cuerpo JSON {strategy, packaging?} como siempre, o multipart (FormData) cuando el creador elige «Imágenes IA con
 * Recraft»: strategy, packaging (JSON), image_source, recraft_style_id, recraft_style_match, recraft_style_note y
 * recraft_style_refs (archivos). Nada se envía a fal.ai ni se cobra aquí.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "No autenticado" }, { status: 401 });
  if (!canAccessLongFormBeta(user)) return NextResponse.json({ error: "Long Form no está disponible para tu cuenta." }, { status: 403 });

  let strategy: unknown, packaging: unknown, rawVoice: unknown, rawQualityProfile: unknown, form: FormData | null = null;
  try {
    if ((request.headers.get("content-type") ?? "").toLowerCase().startsWith("multipart/form-data")) {
      form = await request.formData();
      strategy = form.get("strategy");
      rawVoice = form.get("voice_id");
      rawQualityProfile = form.get("quality_profile") ?? form.get("long_form_quality_profile");
      const rawPackaging = form.get("packaging");
      packaging = typeof rawPackaging === "string" && rawPackaging.trim() ? JSON.parse(rawPackaging) : undefined;
    } else {
      const body = (await request.json()) as {
        strategy?: unknown;
        packaging?: unknown;
        voice_id?: unknown;
        quality_profile?: unknown;
        long_form_quality_profile?: unknown;
      } | null;
      strategy = body?.strategy;
      rawVoice = body?.voice_id;
      rawQualityProfile = body?.quality_profile ?? body?.long_form_quality_profile;
      packaging = body?.packaging;
    }
  } catch {
    return NextResponse.json({ error: "Cuerpo de la solicitud inválido" }, { status: 400 });
  }

  try {
    const service = createServiceClient();
    // Voz elegida: validada en el servidor contra el catálogo de ESTA cuenta (clones privados solo con concesión).
    // Si no es válida o el catálogo no responde, NO se confirma: nunca se sustituye en silencio por la predeterminada.
    // Antes de subir referencias de Recraft: una voz rechazada no deja archivos en la carpeta del pedido.
    let voiceId: string | undefined;
    if (rawVoice != null && rawVoice !== "") {
      const { data: langRow } = await service.from("video_requests").select("language, user_id").eq("id", id).maybeSingle<{ language: string | null; user_id: string }>();
      if (!langRow) return NextResponse.json({ error: "Solicitud no encontrada" }, { status: 404 });
      if (langRow.user_id !== user.id) return NextResponse.json({ error: "No autorizado" }, { status: 403 });
      try {
        voiceId = (await resolveReelVoiceSelection(rawVoice, langRow.language === "en" ? "en" : "es", user)) ?? undefined;
      } catch (e) {
        return NextResponse.json({ error: `${e instanceof Error ? e.message : "La voz seleccionada no está disponible."} No se confirmó ni cobró nada.` }, { status: 400 });
      }
      if (!voiceId) return NextResponse.json({ error: "La selección de voz no está activa. No se confirmó ni cobró nada." }, { status: 400 });
    }
    let recraft: ReelRecraftStyle | undefined;
    let flux = false;
    if (form && String(form.get("image_source") ?? "").trim() === "flux") {
      // «Imágenes IA con FLUX» (second selectable provider): no style, no uploads. Permitted from the session only.
      if (!fluxAllowedFor(user)) return NextResponse.json({ error: "Las imágenes IA con FLUX no están disponibles para esta cuenta todavía. No se confirmó ni cobró nada." }, { status: 400 });
      const { data: row } = await service.from("video_requests").select("user_id, mode, long_form_confirmed_at").eq("id", id)
        .maybeSingle<{ user_id: string; mode: string; long_form_confirmed_at: string | null }>();
      if (!row) return NextResponse.json({ error: "Solicitud no encontrada" }, { status: 404 });
      if (row.user_id !== user.id) return NextResponse.json({ error: "No autorizado" }, { status: 403 });
      if (row.mode !== "long_form") return NextResponse.json({ error: "Esta solicitud no es de Long Form" }, { status: 409 });
      // The choice becomes immutable with the confirmation: never lock FLUX while it cannot be started.
      if (!row.long_form_confirmed_at) {
        const blocker = await fluxProductionBlocker(service);
        if (blocker) return NextResponse.json({ error: fluxBlockedMessage(blocker), code: "FLUX_NOT_READY" }, { status: 409 });
      }
      flux = true;
    } else if (form && String(form.get("image_source") ?? "default") !== "default") {
      const refs = form.getAll("recraft_style_refs").filter((f): f is File => typeof f !== "string" && f.size > 0);
      const choice = parseRecraftSelection({ source: form.get("image_source"), styleId: form.get("recraft_style_id"), match: form.get("recraft_style_match"),
        styleNote: form.get("recraft_style_note"), referenceCount: refs.length, onMissingStyleId: form.get("recraft_style_missing") }, recraftAllowedFor(user));
      if ("error" in choice) return NextResponse.json({ error: choice.error }, { status: 400 });
      if (choice.source === "recraft") {
        // Ownership, mode and state BEFORE writing anything into this request's folder (the confirmation re-checks all).
        const { data: row } = await service.from("video_requests").select("user_id, mode, status, long_form_confirmed_at").eq("id", id)
          .maybeSingle<{ user_id: string; mode: string; status: string; long_form_confirmed_at: string | null }>();
        if (!row) return NextResponse.json({ error: "Solicitud no encontrada" }, { status: 404 });
        if (row.user_id !== user.id) return NextResponse.json({ error: "No autorizado" }, { status: 403 });
        if (row.mode !== "long_form") return NextResponse.json({ error: "Esta solicitud no es de Long Form" }, { status: 409 });
        // The choice becomes immutable with the confirmation: never lock Recraft while it cannot be started.
        if (!row.long_form_confirmed_at) {
          const blocker = await recraftProductionBlocker(service);
          if (blocker) return NextResponse.json({ error: recraftBlockedMessage(blocker), code: "RECRAFT_NOT_READY" }, { status: 409 });
        }
        let referencePaths: string[] = [];
        // Already confirmed: the stored choice wins (idempotent) and nothing is uploaded. Otherwise each confirmation
        // writes to its own folder, so two tabs never overwrite each other's references (the winner keeps its own).
        if (!row.long_form_confirmed_at && row.status === "script_ready" && !choice.styleId) {
          const stored = await storeRecraftReferences(service, `${id}/recraft-style/lf-${randomUUID()}`, refs);
          if ("error" in stored) return NextResponse.json({ error: stored.error.replace("No se ha creado ni cobrado nada.", "No se confirmó ni cobró nada.") }, { status: 400 });
          referencePaths = stored.paths;
        }
        recraft = { styleId: choice.styleId, referencePaths, match: choice.match, styleNote: choice.styleNote, onMissingStyleId: choice.onMissingStyleId };
      }
    }
    const result = await confirmLongFormProduction(createServiceClient(), {
      requestId: id,
      userId: user.id,
      strategy,
      packaging,
      cinematicV6: cinematicV6Enabled(user),
      ...(rawQualityProfile !== undefined && rawQualityProfile !== null && rawQualityProfile !== "" ? { qualityProfile: rawQualityProfile } : {}),
      ...(recraft ? { recraft } : {}),
      ...(flux ? { flux: true } : {}),
      ...(voiceId ? { voiceId } : {}),
    });
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
    return NextResponse.json({ plan: result.plan, confirmedAt: result.confirmedAt, alreadyConfirmed: result.alreadyConfirmed });
  } catch (error) {
    const diagnosticId = generateDiagnosticId();
    logRenderError("POST /confirm-production", error, diagnosticId);
    return NextResponse.json({ error: `No se pudo confirmar el plan de producción. (Código: ${diagnosticId})` }, { status: 500 });
  }
}
