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
    "2. CERO REPETICIÓN VISUAL: prohibido repetir cielos nocturnos, estrellas, horizontes vacíos, techos abovedados oscuros, galaxias o antenas parabólicas en escenas consecutivas o más de 1 vez por Reel salvo que la narración lo exija literalmente.",
    "3. CERO DEFECTOS ANATÓMICOS: evita multitudes densas de rostros frontales y manos en primer plano complejo. Para salas de crisis, bolsa, observatorio o templos usa planos de espaldas, siluetas a contraluz, un único sujeto claro, o planos detalle de monitores/arquitectura/objetos.",
    "4. VARIEDAD DE PLANOS, LUZ Y COLOR: alterna obligatoriamente entre extreme close-up, close-up, medium shot, wide establishing shot, macro detail, low-angle y over-the-shoulder. Alterna también iluminación (luz natural de día, tungsteno cálido interior, fluorescente frío laboratorio, tormenta gris azulada, luz roja bursátil, rayo dorado sagrado).",
    "5. `imagePrompt` (en inglés, 20–45 palabras): sujeto principal + acción visible + escenario concreto + tipo de plano + iluminación cinematográfica + atmósfera + composición vertical 9:16 con centro despejado para subtítulos + sin texto/marcas de agua.",
    "6. `negativePrompt` (en inglés): excluye texto, logos, marcas de agua, manos deformes, rostros deformes, multitudes caóticas, cuerpos fusionados, techos abovedados oscuros repetitivos y explícitamente los clichés de la escena anterior.",
    "7. `stockQueries`: 2–4 consultas concretas en inglés (sujeto + acción + entorno).",
    "8. `fallbackStrategy`: array no vacío terminando en \"motion_graphic\".",
    "9. `narrationText`: copia EXACTA y literal del `text` de cada escena del guion, mismo orden y cantidad.",
  ].join("\n");
}

function buildUserPrompt(script: GeneratedScript, language: ScriptLanguage, correction?: string): string {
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
    "Devuelve ÚNICAMENTE este objeto JSON exacto (TODOS los campos string deben ser strings simples, NUNCA arrays; colorPalette es un string, NO un array):",
    JSON.stringify({
      visualIdentity: {
        characterAgeAndAppearance: "string",
        wardrobe: "string",
        place: "string",
        colorPalette: "string",
        lighting: "string",
        realismLevel: "photorealistic cinematic",
        aspectRatio: "9:16",
        emotionalTone: "string",
        narrativeArc: "string",
      },
      hookDescription: "string",
      closingDescription: "string",
      scenes: [
        {
          id: "scene-0",
          order: 0,
          narrationText: "texto exacto de la escena",
          estimatedDurationSeconds: 3.7,
          literalMeaning: "string",
          emotionalSubtext: "string",
          narrativeGoal: "string",
          dominantEmotion: "string",
          energy: "high",
          subject: "string",
          visibleAction: "string",
          environment: "string",
          timeOfDay: "string",
          shotType: "string",
          cameraMovement: "string",
          lighting: "string",
          colorPalette: "string",
          visualStyle: "string",
          imagePrompt: "string (en inglés, 20-45 palabras)",
          negativePrompt: "string (en inglés)",
          stockQueries: ["query 1", "query 2"],
          resourceType: "generated_image",
          priority: 1,
          confidence: 0.9,
          selectionRationale: "string",
          continuityWithPrevious: "none",
          continuityWithNext: "string",
          maxCostUsd: 0.04,
          fallbackStrategy: ["retry_prompt", "alternate_provider", "validated_stock", "motion_graphic"],
        },
      ],
    }),
    `Genera exactamente ${script.segments.length} entradas en scenes (id: "scene-0".."scene-${script.segments.length - 1}", order: 0..${script.segments.length - 1}).`,
    "Diversidad cinematográfica obligatoria: alterna temperatura de luz (cálida dorada, luz de día neutra, tungsteno ámbar, azul acero, neón contenido) y nunca pongas más de 2 escenas oscuras seguidas. Incluye escala humana real (manos, siluetas, espalda, herramientas) en escenas abstractas (finanzas, religión, ciencia o tecnología).",
    "energy: 'low'|'medium'|'high'. resourceType: 'stock_video'|'generated_image'|'generated_video'|'motion_graphic'|'abstract'. fallbackStrategy: array con valores 'retry_prompt'|'alternate_provider'|'validated_stock'|'motion_graphic'.",
    ...(correction ? ["", `CORRECCIÓN OBLIGATORIA DE SCHEMA:\n${correction}`] : []),
  ].join("\n");
}

function isTransientGeminiError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /\b(429|500|502|503|504)\b|timeout|timed out|abort|fetch failed|ECONNRESET|ETIMEDOUT|rate.?limit/i.test(msg);
}

export type GeminiStoryboardOptions = {
  maxAttempts?: number;
  baseBackoffMs?: number;
  sender?: ReturnType<typeof createGeminiScriptSender>;
  sleep?: (ms: number) => Promise<void>;
};

export async function generateStoryboardWithGemini(
  script: GeneratedScript,
  language: ScriptLanguage = "es",
  options: GeminiStoryboardOptions = {},
): Promise<Storyboard> {
  const maxAttempts = Math.max(1, Math.min(3, options.maxAttempts ?? 3));
  const baseBackoffMs = Math.max(0, options.baseBackoffMs ?? 600);
  const send = options.sender ?? createGeminiScriptSender({ timeoutMs: 60_000 });
  const sleep = options.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  let correction: string | undefined;
  let lastError: unknown;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    let result: Awaited<ReturnType<typeof send>>;
    try {
      result = await send({
        max_tokens: 8192,
        temperature: attempt === 0 ? 0.35 : 0.15,
        responseMimeType: "application/json",
        system: buildSystemPrompt(),
        messages: [{ role: "user", content: buildUserPrompt(script, language, correction) }],
      });
    } catch (err) {
      lastError = err;
      if (isTransientGeminiError(err) && attempt + 1 < maxAttempts) {
        if (baseBackoffMs > 0) await sleep(baseBackoffMs * (attempt + 1));
        continue;
      }
      throw err;
    }

    if (result.stop_reason === "max_tokens") {
      throw new Error("Gemini Visual Director truncó el storyboard (max_tokens).");
    }

    const rawText = result.content.map((c) => c.text).join("").trim();
    const parsedRaw = sanitizeStoryboardStrings(extractJsonObject(rawText));
    const check = StoryboardSchema.safeParse(parsedRaw);
    if (!check.success) {
      lastError = check.error;
      correction = check.error.issues
        .slice(0, 12)
        .map((iss) => `${iss.path.join(".")}: ${iss.message}`)
        .join("\n");
      continue;
    }

    const parsed = check.data;
    if (parsed.scenes.length !== script.segments.length) {
      lastError = new Error(
        `Gemini Visual Director devolvió ${parsed.scenes.length} escenas; se esperaban ${script.segments.length}.`,
      );
      correction = `Se requieren exactamente ${script.segments.length} escenas en scenes[], pero llegaron ${parsed.scenes.length}.`;
      continue;
    }

    // Enforce exact narrationText parity with the input script (never allow paraphrasing).
    return {
      ...parsed,
      scenes: parsed.scenes.map((scene, i) => ({
        ...scene,
        id: `scene-${i}`,
        order: i,
        narrationText: script.segments[i].text,
      })),
    };
  }

  throw lastError instanceof Error ? lastError : new Error("Gemini Visual Director no pudo producir un storyboard válido.");
}
