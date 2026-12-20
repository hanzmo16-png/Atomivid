import { resolveProductionProfile, productionProfileIssues, type ProductionProfile } from "@/lib/video/brand";
import { assertCanGenerate } from "@/lib/billing/quota";
import { persistScriptChange, ScriptPersistenceError } from "@/lib/video/script-persistence";
import { SupplyUnavailableError } from "@/lib/supply/policy";
import { withSupplyContext } from "@/lib/supply/anthropic";
import { NextResponse } from "next/server";
import { scriptSourceOf } from "@/lib/video/own-script";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { getScriptProvider } from "@/lib/providers/script";
import { recordScriptCall, sceneRegenerationsMax, sceneRegenerationsUsed } from "@/lib/billing/usage";
import { classifyScriptError, logScriptError } from "@/lib/video/script-error";
import { ScriptQualityError } from "@/lib/video/script-quality";
import type { GeneratedScript } from "@/lib/providers/types";

// Ver el mismo comentario en ../route.ts: sin esto, una llamada real a
// Claude para regenerar una escena puede superar el límite por defecto de
// la plataforma y la función se corta a medias, entregando un cuerpo
// vacío/truncado al cliente.
export const maxDuration = 60;

type VideoRequestRow = {
  audiovisual_direction?: { productionProfile?: ProductionProfile } | null;
  id: string;
  user_id: string;
  mode: string | null;
  recorded_audio_path: string | null;
  topic: string;
  style: string;
  status: string;
  render_attempts: number;
  script_json: GeneratedScript | null;
};

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "No autenticado" }, { status: 401 });
  }

  // Misma red de seguridad que en ../route.ts: todo lo que sigue queda
  // envuelto en un único try/catch, para que cualquier fallo inesperado
  // devuelva JSON válido en vez de un cuerpo vacío.
  try {
    const body = (await request.json().catch(() => null)) as { sceneIndex?: number } | null;
    const sceneIndex = body?.sceneIndex;
    if (typeof sceneIndex !== "number" || sceneIndex < 0) {
      return NextResponse.json({ error: "sceneIndex inválido" }, { status: 400 });
    }

    const service = createServiceClient();

    const { data: videoRequest, error } = await service
      .from("video_requests")
      .select("id, user_id, mode, topic, style, status, script_json, recorded_audio_path, render_attempts, audiovisual_direction")
      .eq("id", id)
      .single<VideoRequestRow>();

    if (error || !videoRequest) {
      return NextResponse.json({ error: "Solicitud no encontrada" }, { status: 404 });
    }
    if (videoRequest.user_id !== user.id) {
      return NextResponse.json({ error: "No autorizado" }, { status: 403 });
    }
    if (videoRequest.recorded_audio_path) return NextResponse.json({ error: "La grabación no requiere regenerar escenas." }, { status: 409 });
    if (videoRequest.status !== "script_ready" || !videoRequest.script_json) {
      return NextResponse.json(
        { error: "El guion no está listo para editar" },
        { status: 409 },
      );
    }
    const current = videoRequest.script_json.segments[sceneIndex];
    if (!current) {
      return NextResponse.json({ error: "Esa escena no existe" }, { status: 400 });
    }
    // Control de costos (2026-10-18): regenerating a scene is a paid script call; it requires the same
    // customer rights as generating the script (it used to skip the plan check entirely).
    let plan: Awaited<ReturnType<typeof assertCanGenerate>>;
    try {
      plan = await assertCanGenerate(service, user.id, videoRequest.mode ?? "visual", user);
    } catch {
      return NextResponse.json({ error: "No pudimos verificar tu plan en este momento. No se regeneró la escena ni se hizo ninguna llamada de pago; vuelve a intentarlo en unos minutos." }, { status: 503 });
    }
    if (!plan.allowed) {
      return NextResponse.json({ error: `${plan.reason} No se regeneró la escena ni se hizo ninguna llamada de pago; tu guion se conserva.` }, { status: 402 });
    }

    // Tope de gasto por solicitud: antes de cualquier llamada de pago.
    const used = await sceneRegenerationsUsed(service, id);
    if (used === null) {
      return NextResponse.json({ error: "No pudimos verificar cuántas escenas has regenerado. No se regeneró la escena ni se hizo ninguna llamada de pago; vuelve a intentarlo en unos minutos." }, { status: 503 });
    }
    if (used >= sceneRegenerationsMax()) {
      return NextResponse.json({ error: `Ya regeneraste escenas ${used} veces en este video, el máximo permitido. No se hizo ninguna llamada de pago; tu guion se conserva y puedes editar el texto de la escena a mano.` }, { status: 429 });
    }

    const productionProfile = resolveProductionProfile(videoRequest.audiovisual_direction?.productionProfile, "short", user.id);
    let newScene;
    try {
      const scriptProvider = getScriptProvider();
      if (scriptProvider.name !== "anthropic") {
        // Mismo principio que en ../route.ts: nunca presentar contenido de
        // respaldo como si fuera el resultado real de una regeneración.
        throw new ScriptQualityError({
          ok: false,
          issue: "fallback_provider",
          detail: `El proveedor de guion usado fue "${scriptProvider.name}", no el proveedor de IA principal.`,
        });
      }

      newScene = await withSupplyContext(id, () => scriptProvider.regenerateScene({
        productionProfile,
        topic: videoRequest.topic,
        style: videoRequest.style,
        script: videoRequest.script_json as GeneratedScript,
        sceneIndex,
      }));

      const otherVisualQueries = videoRequest.script_json.segments
        .filter((_, i) => i !== sceneIndex)
        .map((s) => s.visualQuery.trim().toLowerCase());
      if (otherVisualQueries.includes(newScene.visualQuery.trim().toLowerCase())) {
        throw new ScriptQualityError({
          ok: false,
          issue: "duplicate_visual_queries",
          detail: "La escena regenerada pide la misma búsqueda visual que otra escena.",
        });
      }
    } catch (err) {
      if (err instanceof SupplyUnavailableError) return NextResponse.json({ error: err.customerMessage }, { status: 503, headers: { "Retry-After": "300" } });
      logScriptError("POST /script/regenerate-scene", err);
      return NextResponse.json({ error: classifyScriptError(err) }, { status: err instanceof ScriptPersistenceError ? err.status : 500 });
    }

    const segments = [...videoRequest.script_json.segments];
    // «Usar mi propio guion»: the narration is the customer's and is never rewritten without their acceptance;
    // regenerating a scene of an own script refreshes only its visual fields.
    if (scriptSourceOf(videoRequest.script_json) === "own") {
      newScene = { ...newScene, text: current.text, emphasisWords: newScene.emphasisWords?.filter(w => current.text.includes(w)) };
    }
    if (scriptSourceOf(videoRequest.script_json) !== "own") {
      const issues = productionProfileIssues(productionProfile, newScene.text);
      if (issues.length) throw new Error(issues.join("; "));
    }
    segments[sceneIndex] = newScene;
    const script: GeneratedScript = { ...videoRequest.script_json, segments };

    await persistScriptChange(service, videoRequest, { script_json: script });

    const inputChars = videoRequest.topic.length + videoRequest.style.length + current.text.length;
    const outputChars = newScene.text.length + newScene.visualQuery.length;
    await recordScriptCall(service, id, { inputChars, outputChars, isRegeneration: true }).catch(
      (err) => {
        console.warn(`No se pudo registrar el costo de regeneración de ${id}:`, err);
      },
    );

    return NextResponse.json({ scene: newScene, script });
  } catch (err) {
    logScriptError("POST /script/regenerate-scene (inesperado)", err);
    return NextResponse.json({ error: classifyScriptError(err) }, { status: err instanceof ScriptPersistenceError ? err.status : 500 });
  }
}
