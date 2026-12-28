/**
 * Gemini-first ScriptProvider for Reels / Shorts (9:16 vertical).
 *
 * Reuses `createGeminiScriptSender` (pure `fetch`, strictly independent `GEMINI_API_KEY`,
 * sent only via `x-goog-api-key` header, zero fallback to `ANTHROPIC_API_KEY` or `VEO_API_KEY`).
 * Enforces distinct visual concepts per scene, anti-cliché rules (no repetitive radio telescopes
 * unless literally narrated), strong 0–2s hook, and accurate word-count pacing.
 */
import { z } from "zod";
import { targetWordsFor } from "@/lib/video/script-pacing";
import { requireScriptOutput } from "@/lib/video/script-output";
import { checkScriptEditorialQuality } from "@/lib/video/editorial-qa";
import type { GeneratedScript, ScriptLanguage, ScriptProvider, ScriptScene } from "../types";
import { createGeminiScriptSender } from "./gemini-script";

const EnergySchema = z.enum(["low", "medium", "high"]);

const ReelSceneSchema = z.object({
  text: z.string().min(1),
  visualQuery: z.string().min(1),
  visualConcepts: z.array(z.string().min(1)).min(2).max(3).optional(),
  excludedTerms: z.array(z.string()).optional(),
  energy: EnergySchema.optional(),
  emphasisWords: z.array(z.string()).optional(),
});

const ReelScriptSchema = z.object({
  title: z.string().min(1),
  segments: z.array(ReelSceneSchema).min(1),
});

const LANGUAGE_NAME: Record<ScriptLanguage, string> = {
  es: "español",
  en: "inglés (English)",
};

function countWords(segments: ReadonlyArray<{ text: string }>): number {
  return segments.reduce((sum, s) => sum + s.text.split(/\s+/).filter(Boolean).length, 0);
}

function extractJsonObject(raw: string): unknown {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) {
    throw new Error("Gemini no devolvió un objeto JSON válido para el guion del Reel.");
  }
  return JSON.parse(cleaned.slice(start, end + 1));
}

function buildSystemPrompt(): string {
  return [
    "Eres un guionista y director de fotografía experto en Reels y YouTube Shorts verticales (9:16, 1080x1920) de calidad cinematográfica comercial.",
    "Devuelve ÚNICAMENTE JSON válido con la forma exacta:",
    `{"title":"...","segments":[{"text":"...","visualQuery":"...","visualConcepts":["...","..."],"excludedTerms":["..."],"energy":"high|medium|low","emphasisWords":["..."]}]}`,
    "REGLAS ESTRICTAS:",
    "1. HOOK INMEDIATO (0–2 s): la primera escena abre en frío con una pregunta perturbadora, paradoja o imagen mental de alto impacto. Prohibido saludar o dar preámbulos.",
    "2. RIGOR Y ENTRETENIMIENTO: combina curiosidad, tensión y asombro con ciencia responsable (sin inventar hechos ni presentar especulación como prueba).",
    "3. DIVERSIDAD VISUAL REAL: cada escena DEBE mostrar un objeto, entorno y composición COMPLETAMENTE DISTINTOS. Prohibido repetir el mismo objeto (ej. radiotelescopios, antenas parabólicas, cúpulas de observatorio o galaxias genéricas) en escenas consecutivas o más de 1 vez por Reel, salvo que la narración nombre literalmente ese objeto.",
    "4. CALIDAD FOTOGRÁFICA EN `visualQuery` y `visualConcepts` (en inglés, 3–6 palabras concretas cada uno): describe sujeto + entorno + acción/luz real (ej. 'scientist examining deep ice core', 'glowing hydrothermal ocean vent', 'shocked astronomer in dim lab'). NUNCA uses clichés abstractos como 'success', 'celebration', 'winner', 'hooray', 'diploma', 'text' ni 'neon hologram'.",
    "5. `visualQuery` debe coincidir con `visualConcepts[0]`.",
    "6. `emphasisWords`: 1–3 palabras exactas presentes literalmente en `text` (mismo idioma de narración).",
    "7. CIERRE MEMORABLE: la última escena deja una idea o pregunta que invita a volver a ver o reflexionar.",
  ].join("\n");
}

function buildUserPrompt(input: {
  topic: string;
  style: string;
  durationSeconds: number;
  language: ScriptLanguage;
  targetWords: number;
  sceneCount: number;
  sourceText?: string;
  correction?: string;
}): string {
  const perSceneWords = Math.max(8, Math.round(input.targetWords / Math.max(1, input.sceneCount)));
  const lines = [
    `Idioma de narración y título: ${LANGUAGE_NAME[input.language]}.`,
    `Tema: ${input.topic}`,
    `Estilo visual: ${input.style}`,
    `Duración objetivo: ${input.durationSeconds} segundos.`,
    `Cantidad EXACTA de palabras habladas (sumando todos los 'text'): ${input.targetWords} palabras (tolerancia máxima ±10%, es decir ${Math.floor(input.targetWords * 0.9)}–${Math.ceil(input.targetWords * 1.1)} palabras).`,
    `Número sugerido de escenas dinámicas: ${input.sceneCount} escenas (~${perSceneWords} palabras por escena, frases cortas y contundentes, sin cortes lentos > 5 s).`,
  ];
  if (input.sourceText?.trim()) {
    lines.push(`Texto base del cliente para adaptar fielmente:\n${input.sourceText.trim()}`);
  }
  if (input.correction) {
    lines.push(`CORRECCIÓN OBLIGATORIA: ${input.correction}`);
  }
  return lines.join("\n");
}

export const geminiScriptProvider: ScriptProvider = {
  name: "gemini",

  async generateScript(input): Promise<GeneratedScript> {
    const language: ScriptLanguage = input.language === "en" ? "en" : "es";
    const targetWords = targetWordsFor(input.durationSeconds);
    const minWords = Math.floor(targetWords * 0.9);
    const maxWords = Math.ceil(targetWords * 1.1);
    const sceneCount = Math.max(7, Math.min(10, Math.round(input.durationSeconds / 3.75)));
    const send = createGeminiScriptSender({ timeoutMs: 60_000 });

    let bestScript: GeneratedScript | null = null;
    let bestStopReason: "end_turn" | "max_tokens" | null = null;
    let bestDistance = Number.POSITIVE_INFINITY;
    let correction: string | undefined;

    for (let attempt = 0; attempt < 4; attempt++) {
      const result = await send({
        max_tokens: 2048,
        temperature: attempt === 0 ? 0.65 : 0.25,
        responseMimeType: "application/json",
        system: buildSystemPrompt(),
        messages: [
          {
            role: "user",
            content: buildUserPrompt({
              topic: input.topic,
              style: input.style,
              durationSeconds: input.durationSeconds,
              language,
              targetWords,
              sceneCount,
              sourceText: input.sourceText,
              correction,
            }),
          },
        ],
      });

      const rawText = result.content.map((c) => c.text).join("").trim();
      const parsed = ReelScriptSchema.parse(extractJsonObject(rawText));
      const script: GeneratedScript = {
        title: parsed.title.trim(),
        segments: parsed.segments.map((s) => ({
          text: s.text.trim(),
          visualQuery: s.visualQuery.trim(),
          ...(s.visualConcepts ? { visualConcepts: s.visualConcepts.map((c) => c.trim()) } : {}),
          ...(s.excludedTerms ? { excludedTerms: s.excludedTerms.map((t) => t.trim()) } : {}),
          ...(s.energy ? { energy: s.energy } : {}),
          ...(s.emphasisWords ? { emphasisWords: s.emphasisWords.map((w) => w.trim()) } : {}),
        })),
      };

      const words = countWords(script.segments);
      const editorial = checkScriptEditorialQuality(script, { language });
      const distance = Math.abs(words - targetWords) + editorial.errors.length * 100;
      if (distance < bestDistance) {
        bestDistance = distance;
        bestScript = script;
        bestStopReason = result.stop_reason;
      }
      if (words >= minWords && words <= maxWords && editorial.ok) {
        return requireScriptOutput({ stop_reason: result.stop_reason, parsed_output: script });
      }
      const perScene = script.segments
        .map((s, i) => `E${i + 1} (${s.text.split(/\s+/).filter(Boolean).length}p): "${s.text}"`)
        .join("\n");
      const editorialNote = editorial.ok
        ? ""
        : `\nERRORES EDITORIALES/ORTOGRÁFICOS A CORREGIR:\n${editorial.errors.map((e) => `- Escena ${(e.sceneIndex ?? 0) + 1}: ${e.detail}`).join("\n")}`;
      const delta = words - targetWords;
      const lengthNote =
        words >= minWords && words <= maxWords
          ? `Mantén la longitud actual (${words} palabras, dentro de ${minWords}–${maxWords}).`
          : delta > 0
            ? `Tu borrador anterior sumó ${words} palabras (SOBRAN ${delta}). NO inventes escenas nuevas: acorta las mismas frases para que la suma EXACTA quede entre ${minWords} y ${maxWords} palabras (objetivo ${targetWords}, aprox. ${Math.max(8, Math.floor(targetWords / script.segments.length))} palabras por escena).`
            : `Tu borrador anterior sumó ${words} palabras (FALTAN ${Math.abs(delta)}). Amplía ligeramente las mismas frases para que la suma EXACTA quede entre ${minWords} y ${maxWords} palabras (objetivo ${targetWords}).`;
      correction = `${lengthNote}${editorialNote}\nBorrador a corregir:\n${perScene}`;
    }

    return requireScriptOutput({ stop_reason: bestStopReason, parsed_output: bestScript });
  },

  async planOwnScript(input): Promise<GeneratedScript> {
    const language: ScriptLanguage = input.language === "en" ? "en" : "es";
    const send = createGeminiScriptSender({ timeoutMs: 60_000 });
    const numbered = input.scenes.map((s, i) => `${i + 1}. ${s}`).join("\n");
    const result = await send({
      max_tokens: 2048,
      temperature: 0.4,
      responseMimeType: "application/json",
      system: buildSystemPrompt(),
      messages: [
        {
          role: "user",
          content: [
            `Idioma: ${LANGUAGE_NAME[language]}. Estilo: ${input.style}.`,
            "Conserva EXACTAMENTE cada escena de texto (verbatim, mismo orden, sin reescribir ni una letra) y asigna únicamente `visualQuery`, `visualConcepts`, `excludedTerms`, `energy` y `emphasisWords` diversos y cinematográficos:",
            numbered,
          ].join("\n"),
        },
      ],
    });
    const rawText = result.content.map((c) => c.text).join("").trim();
    const parsed = ReelScriptSchema.parse(extractJsonObject(rawText));
    if (parsed.segments.length !== input.scenes.length) {
      throw new Error(`Gemini devolvió ${parsed.segments.length} escenas; se esperaban ${input.scenes.length}.`);
    }
    return {
      title: parsed.title.trim(),
      segments: parsed.segments.map((s, i) => ({
        ...s,
        text: input.scenes[i],
      })),
    };
  },

  async regenerateScene(input): Promise<ScriptScene> {
    const target = input.script.segments[input.sceneIndex];
    if (!target) throw new Error(`Índice de escena fuera de rango: ${input.sceneIndex}`);
    const send = createGeminiScriptSender({ timeoutMs: 45_000 });
    const result = await send({
      max_tokens: 768,
      temperature: 0.7,
      responseMimeType: "application/json",
      system:
        "Devuelve ÚNICAMENTE un objeto JSON de UNA escena con la forma {\"text\":\"...\",\"visualQuery\":\"...\",\"visualConcepts\":[\"...\",\"...\"],\"excludedTerms\":[\"...\"],\"energy\":\"high|medium|low\",\"emphasisWords\":[\"...\"]}. Evita clichés visuales y repeticiones con las demás escenas.",
      messages: [
        {
          role: "user",
          content: [
            `Tema: ${input.topic}. Estilo: ${input.style}.`,
            `Escena a reescribir (#${input.sceneIndex + 1}): ${target.text}`,
            `Otros conceptos visuales ya usados (NO repetir): ${input.script.segments.filter((_, i) => i !== input.sceneIndex).map((s) => s.visualQuery).join(" | ")}`,
          ].join("\n"),
        },
      ],
    });
    const rawText = result.content.map((c) => c.text).join("").trim();
    const parsed = ReelSceneSchema.parse(extractJsonObject(rawText));
    return {
      text: parsed.text.trim(),
      visualQuery: parsed.visualQuery.trim(),
      ...(parsed.visualConcepts ? { visualConcepts: parsed.visualConcepts } : {}),
      ...(parsed.excludedTerms ? { excludedTerms: parsed.excludedTerms } : {}),
      ...(parsed.energy ? { energy: parsed.energy } : {}),
      ...(parsed.emphasisWords ? { emphasisWords: parsed.emphasisWords } : {}),
    };
  },
};
