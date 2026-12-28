/**
 * Independent contextual editorial reviewer (Gemini-first, zero Anthropic).
 *
 * Complements deterministic `editorial-qa.ts` by reviewing the FULL script in
 * context for spelling, grammar, agreement, naturalness, non-existent/invented
 * words (beyond any fixed dictionary), and TTS pronunciation clarity BEFORE
 * spending on ElevenLabs TTS.
 */
import { z } from "zod";
import { createGeminiScriptSender } from "@/lib/providers/script/gemini-script";
import type { GeneratedScript, ScriptLanguage } from "@/lib/providers/types";

const ContextualIssueSchema = z.object({
  sceneIndex: z.number().int().min(0),
  severity: z.enum(["error", "warning"]),
  category: z.enum(["spelling", "grammar", "non_existent_word", "agreement", "naturalness", "pronunciation", "coherence"]),
  original: z.string(),
  correction: z.string(),
  reason: z.string(),
});

const ReviewSchema = z.object({
  approved: z.boolean(),
  summary: z.string(),
  issues: z.array(ContextualIssueSchema),
});

export type ContextualEditorialReview = z.infer<typeof ReviewSchema>;

function extractJson(raw: string): unknown {
  const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("El revisor editorial no devolvió JSON válido.");
  return JSON.parse(cleaned.slice(start, end + 1));
}

export async function reviewScriptContextually(
  script: Pick<GeneratedScript, "title" | "segments">,
  language: ScriptLanguage = "es",
): Promise<ContextualEditorialReview> {
  const send = createGeminiScriptSender({ timeoutMs: 30_000 });
  const langLabel = language === "en" ? "inglés" : "español";
  const numbered = script.segments.map((s, i) => `Escena ${i}: ${s.text}`).join("\n");

  const result = await send({
    max_tokens: 1500,
    temperature: 0.1,
    responseMimeType: "application/json",
    system: [
      `Eres un corrector editorial senior independiente de ${langLabel} para locución comercial de alto nivel.`,
      "Revisa TODAS las frases en contexto y detecta CUALQUIER palabra inexistente o deformada, falta ortográfica, error de concordancia de género/número/tiempo verbal, frase poco natural o difícil de pronunciar por voz sintetizada.",
      "No apruebes el guion si existe al menos un error real (`approved: false`).",
      'Devuelve ÚNICAMENTE JSON válido: {"approved":boolean,"summary":"...","issues":[{"sceneIndex":0,"severity":"error|warning","category":"spelling|grammar|non_existent_word|agreement|naturalness|pronunciation|coherence","original":"...","correction":"...","reason":"..."}]}',
      "Si el texto está impecable, devuelve approved: true y issues: [].",
    ].join("\n"),
    messages: [{ role: "user", content: `Título: ${script.title}\n\n${numbered}` }],
  });

  const text = result.content.map((c) => c.text).join("").trim();
  return ReviewSchema.parse(extractJson(text));
}
