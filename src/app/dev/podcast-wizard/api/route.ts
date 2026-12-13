import { NextResponse } from "next/server";
import { studioAction } from "@/lib/podcast/v3/api";
import { HARNESS_USER, HARNESS_VOICES } from "../fixtures";

/**
 * Estimación del arnés (solo `next dev`): el MISMO studioAction que /api/podcast/v3 con proveedores de planificación,
 * sin base ni IA. Solo «estimate» y la plantilla gratuita «script»; todo lo demás se rechaza.
 */
export async function POST(request: Request) {
  if (process.env.NODE_ENV === "production") return NextResponse.json({ error: "No encontrado." }, { status: 404 });
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (body?.action !== "estimate" && body?.action !== "script") return NextResponse.json({ error: "El arnés solo estima (sin generar ni cobrar).", code: "ARNES" }, { status: 403 });
  const no = async () => { throw new Error("arnés: sin escritura"); };
  const out = await studioAction({ userId: HARNESS_USER.id, viewer: HARNESS_USER, voices: async () => HARNESS_VOICES, enabled: false, llm: null, llmStep: null,
    insert: no, load: async () => null, authorize: async () => false, dispatch: async () => false, ownsAvatar: async () => true, recraftBlocker: async () => null, heygenToday: async () => null }, body);
  return NextResponse.json(out.body, { status: out.status });
}
