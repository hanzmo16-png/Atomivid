import { requireRealProvider } from "@/lib/providers/production";
import type { GeneratedScript, ScriptLanguage } from "@/lib/providers/types";
import { getFeatureFlags } from "@/lib/video/feature-flags";
import { generateStoryboard as generateStoryboardReal } from "./visual-director";
import { generateStoryboardWithGemini } from "./gemini-director";
import { simulateStoryboard } from "./simulate";
import type { Storyboard } from "./types";

export type StoryboardSource = "gemini" | "claude" | "simulated";

/**
 * Punto único de entrada al Visual Director. Respeta VISUAL_DIRECTOR_ENABLED
 * (ver feature-flags.ts): prioriza Gemini cuando GEMINI_API_KEY está configurada
 * (sin llamadas comerciales inesperadas a Anthropic), mantiene Claude cuando se
 * pide explícitamente `SCRIPT_PROVIDER=anthropic`, y cae a la construcción
 * determinista (`simulate.ts`, claramente marcada como `simulated`) si está
 * apagado o faltan claves.
 */
export async function buildStoryboard(
  script: GeneratedScript,
  language: ScriptLanguage = "es",
): Promise<{ storyboard: Storyboard; source: StoryboardSource }> {
  const flags = getFeatureFlags();
  const explicitProvider = process.env.SCRIPT_PROVIDER?.trim().toLowerCase();
  const hasGemini = Boolean(process.env.GEMINI_API_KEY?.trim());
  const hasAnthropic = Boolean(process.env.ANTHROPIC_API_KEY?.trim());

  if (flags.visualDirectorEnabled) {
    if (explicitProvider !== "anthropic" && hasGemini) {
      const storyboard = await generateStoryboardWithGemini(script, language);
      return { storyboard, source: "gemini" };
    }
    if (explicitProvider === "anthropic" && hasAnthropic) {
      const storyboard = await generateStoryboardReal(script, language);
      return { storyboard, source: "claude" };
    }
  }

  requireRealProvider("storyboard", false);
  return { storyboard: simulateStoryboard(script), source: "simulated" };
}

export * from "./types";
export { generateStoryboard as generateStoryboardWithClaude, StoryboardGenerationError } from "./visual-director";
export { generateStoryboardWithGemini } from "./gemini-director";
export { simulateStoryboard } from "./simulate";
