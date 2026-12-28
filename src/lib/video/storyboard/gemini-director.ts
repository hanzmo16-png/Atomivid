/**
 * Gemini-first Visual Director for Reels & Shorts (9:16 vertical).
 *
 * Uses `createGeminiScriptSender` (strictly independent `GEMINI_API_KEY`,
 * sent only via `x-goog-api-key`, zero fallback to `ANTHROPIC_API_KEY` or `VEO_API_KEY`).
 * Produces a real `StoryboardSchema`-validated plan with distinct subject, action,
 * environment, shot type, camera movement, lighting, emotion, and continuity per scene.
 * Strictly forbids repetitive night skies, stars, horizons, and radio telescopes unless
 * literally narrated in that scene.
 */
import type { GeneratedScript, ScriptLanguage } from "@/lib/providers/types";
import { createGeminiScriptSender } from "@/lib/providers/script/gemini-script";
import { StoryboardSchema, type Storyboard } from "./types";
import { sanitizeStoryboardStrings } from "./sanitize";

const LANGUAGE_NAME: Record<ScriptLanguage, string> = { es: "español", en: "inglés" };

function extractJsonObject(raw: string): unknown {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) {
    throw new Error("Gemini Visual Director no devolvió un objeto JSON válido.");
  }
  return JSON.parse(cleaned.slice(start, end + 1));
}

function buildSystemPrompt(): string {
  return [
    "Eres el director de fotografía y director creativo visual de ATOMIVID para Reels verticales 9:16 (1080x1920) de calidad cinematográfica comercial.",
    "Devuelve ÚNICAMENTE JSON válido que cumpla exactamente el contrato de Storyboard (visualIdentity, hookDescription, closingDescription, scenes[]).",
    "REGLAS DE EXCELENCIA CINEMATOGRÁFICA:",
    "1. CORRESPONDENCIA LITERAL Y NARRATIVA: cada escena DEBE representar su concepto narrativo concreto. Ejemplos:",
    "   - Detección de señal → observatorio activo y científicos reaccionando frente a monitores reales.",
    "   - Gobiernos → centro de crisis, pantallas de radar, líderes en tensión.",
    "   - Colapso financiero → piso de bolsa, pantallas bursátiles en rojo, operadores alarmados.",
    "   - Religión → líderes religiosos o multitud silenciosa en arquitectura sagrada.",
    "   - Catástrofes → fenómenos naturales intensos, tormentas, mareas, infraestructura afectada.",
    "   - Tecnología → ingeniería desconocida, laboratorio avanzado, artefacto metálico real.",
    "   - Revelación → señal de espacio profundo o visualización científica limpia.",
    "2. CERO REPETICIÓN VISUAL: prohibido repetir cielos nocturnos, estrellas, horizontes vacíos, galaxias o antenas parabólicas en escenas consecutivas o más de 1 vez por Reel salvo que la narración lo exija literalmente.",
    "3. VARIEDAD DE PLANOS Y ÓPTICA: alterna obligatoriamente entre extreme close-up, close-up, medium shot, wide establishing shot, macro detail, low-angle y over-the-shoulder.",
    "4. `imagePrompt` (en inglés, 20–45 palabras): sujeto principal + acción visible + escenario concreto + tipo de plano + iluminación cinematográfica + atmósfera + composición vertical 9:16 con centro despejado para subtítulos + sin texto/marcas de agua.",
    "5. `negativePrompt` (en inglés): excluye texto, logos, marcas de agua, manos deformes y explícitamente los clichés de la escena anterior.",
    "6. `stockQueries`: 2–4 consultas concretas en inglés (sujeto + acción + entorno).",
    "7. `fallbackStrategy`: array no vacío terminando en \"motion_graphic\".",
    "8. `narrationText`: copia EXACTA y literal del `text` de cada escena del guion, mismo orden y cantidad.",
  ].join("\n");
}

function buildUserPrompt(script: GeneratedScript, language: ScriptLanguage): string {
  const scenesText = script.segments
    .map((s, i) => `Escena ${i} (id: "scene-${i}", query sugerida: "${s.visualQuery}"): "${s.text}"`)
    .join("\n");
  return [
    `Idioma de la narración: ${LANGUAGE_NAME[language]}.`,
    `Título: ${script.title}`,
    `Total de escenas exacto: ${script.segments.length}.`,
    "Guion completo:",
    scenesText,
    "",
    "Genera el JSON completo con `visualIdentity` (aspectRatio: \"9:16\"), `hookDescription`, `closingDescription`, y `scenes` con exactamente una entrada por escena.",
    "Asegúrate de que `order` sea 0..N-1, `id` sea 'scene-0'..'scene-{N-1}', `resourceType` sea 'generated_image' | 'stock_video' | 'motion_graphic' | 'abstract', `priority` 1..5, `confidence` 0..1, `maxCostUsd` >= 0, y `energy` sea 'low' | 'medium' | 'high'.",
    "Sé conciso (una frase por campo de texto) para que el JSON no se trunque.",
  ].join("\n");
}

export async function generateStoryboardWithGemini(
  script: GeneratedScript,
  language: ScriptLanguage = "es",
): Promise<Storyboard> {
  const send = createGeminiScriptSender({ timeoutMs: 60_000 });
  const result = await send({
    max_tokens: 8192,
    temperature: 0.35,
    responseMimeType: "application/json",
    system: buildSystemPrompt(),
    messages: [{ role: "user", content: buildUserPrompt(script, language) }],
  });

  if (result.stop_reason === "max_tokens") {
    throw new Error("Gemini Visual Director truncó el storyboard (max_tokens).");
  }

  const rawText = result.content.map((c) => c.text).join("").trim();
  const parsedRaw = extractJsonObject(rawText);
  const parsed = StoryboardSchema.parse(parsedRaw);

  if (parsed.scenes.length !== script.segments.length) {
    throw new Error(
      `Gemini Visual Director devolvió ${parsed.scenes.length} escenas; se esperaban ${script.segments.length}.`,
    );
  }

  // Enforce exact narrationText parity with the input script (never allow paraphrasing).
  const aligned: Storyboard = {
    ...parsed,
    scenes: parsed.scenes.map((scene, i) => ({
      ...scene,
      id: `scene-${i}`,
      order: i,
      narrationText: script.segments[i].text,
    })),
  };

  return sanitizeStoryboardStrings(aligned);
}
