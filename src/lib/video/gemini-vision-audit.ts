/**
 * Independent Multimodal Visual Audit via Gemini Vision API (zero Anthropic).
 *
 * Evaluates ACTUAL generated image pixels (base64 inline_data) against each
 * scene's narration text — never certifies purely from prompts or metadata.
 * Sends `GEMINI_API_KEY` solely via `x-goog-api-key` header.
 */
import { z } from "zod";

const SceneVisionEvalSchema = z.object({
  sceneIndex: z.number().int().min(0),
  correspondenceScore: z.number().min(0).max(10),
  cinematicScore: z.number().min(0).max(10),
  anatomyPhysicsOk: z.boolean(),
  verticalCompositionOk: z.boolean(),
  unwantedTextOrArtifacts: z.boolean(),
  skyHorizonRepetitionRisk: z.boolean(),
  observedSubject: z.string(),
  defects: z.array(z.string()),
});

const VisionAuditSchema = z.object({
  overallScore: z.number().min(0).max(10),
  visualDiversityScore: z.number().min(0).max(10),
  approved: z.boolean(),
  summary: z.string(),
  scenes: z.array(SceneVisionEvalSchema),
});

export type VisionAuditReport = z.infer<typeof VisionAuditSchema> & {
  visualEffective: "measured" | "unverified";
  model: string;
};

export type SceneImageInput = {
  sceneIndex: number;
  narrationText: string;
  mimeType: string;
  bytes: Buffer;
};

function extractJson(raw: string): unknown {
  const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("Gemini Vision no devolvió JSON válido.");
  return JSON.parse(cleaned.slice(start, end + 1));
}

export async function auditImagesWithGeminiVision(
  images: readonly SceneImageInput[],
  opts: { model?: string; timeoutMs?: number; phase?: "raw" | "mp4" } = {},
): Promise<VisionAuditReport> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY ausente para evaluación visual multimodal.");
  }
  const model = opts.model ?? (process.env.GEMINI_SCRIPT_MODEL?.trim() || "gemini-3.5-flash-lite");
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const isMp4 = opts.phase === "mp4";

  const parts: Array<Record<string, unknown>> = [
    {
      text: [
        "Eres un director de fotografía y auditor visual multimodal estricto.",
        "Evalúa ÚNICAMENTE lo que REALMENTE VES en los píxeles de cada imagen adjunta (en orden Escena 0..N-1), comparándolo con su narración.",
        ...(isMp4
          ? [
              "CONTEXTO DE DIVULGACIÓN OBLIGATORIA (MP4 final): la etiqueta legal visible «Recreación IA» y los subtítulos de narración en la banda inferior son elementos de interfaz legítimos y obligatorios de AtomicVid. NO los penalices ni marques unwantedTextOrArtifacts=true únicamente por ellos.",
              "SÍ debes marcar unwantedTextOrArtifacts=true y penalizar si hay texto corrupto, logotipos, marcas de agua o artefactos generados DENTRO de la imagen fotográfica de fondo.",
            ]
          : []),
        "Evalúa: correspondencia real narración↔imagen (0-10), calidad cinematográfica (0-10), anatomía y física coherente, composición vertical 9:16 (sin cortes raros ni franjas negras), presencia de texto/artefactos indeseados, riesgo de repetición de cielos nocturnos/estrellas/horizontes, y diversidad visual global (0-10).",
        "No seas complaciente: puntúa con honestidad profesional.",
        'Devuelve ÚNICAMENTE JSON válido: {"overallScore":0-10,"visualDiversityScore":0-10,"approved":boolean,"summary":"...","scenes":[{"sceneIndex":0,"correspondenceScore":0-10,"cinematicScore":0-10,"anatomyPhysicsOk":boolean,"verticalCompositionOk":boolean,"unwantedTextOrArtifacts":boolean,"skyHorizonRepetitionRisk":boolean,"observedSubject":"...","defects":["..."]}]}',
      ].join("\n"),
    },
  ];

  for (const img of images) {
    parts.push({ text: `Imagen de Escena ${img.sceneIndex} — Narración: "${img.narrationText}"` });
    parts.push({
      inline_data: {
        mime_type: img.mimeType,
        data: img.bytes.toString("base64"),
      },
    });
  }

  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify({
      contents: [{ role: "user", parts }],
      generationConfig: {
        temperature: 0.1,
        maxOutputTokens: 4096,
        responseMimeType: "application/json",
      },
    }),
    signal: AbortSignal.timeout(opts.timeoutMs ?? 90_000),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Gemini Vision HTTP ${res.status}: ${body.slice(0, 300)}`);
  }

  const payload = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const rawText = (payload.candidates?.[0]?.content?.parts ?? [])
    .map((p) => p.text ?? "")
    .join("")
    .trim();
  const parsed = VisionAuditSchema.parse(extractJson(rawText));
  return {
    ...parsed,
    visualEffective: "measured",
    model,
  };
}
