import { requireRealProvider } from "../production";
import type { ScriptProvider } from "../types";
import { realScriptProvider } from "./real";
import { geminiScriptProvider } from "./gemini-reel";
import { fixtureScriptProvider } from "./fixture";

export function getScriptProvider(): ScriptProvider {
  const requested = process.env.SCRIPT_PROVIDER?.trim();
  const hasGemini = Boolean(process.env.GEMINI_API_KEY?.trim());
  const hasAnthropic = Boolean(process.env.ANTHROPIC_API_KEY?.trim());
  const realConfigured =
    requested === "gemini"
      ? hasGemini
      : requested === "anthropic"
        ? hasAnthropic
        : hasGemini || hasAnthropic;
  requireRealProvider("script", realConfigured);
  if (requested === "fixture") return fixtureScriptProvider;
  if (requested === "gemini") return geminiScriptProvider;
  if (requested === "anthropic") return realScriptProvider;
  // Gemini-first default: never fall back unexpectedly to Anthropic when GEMINI_API_KEY is configured.
  if (hasGemini) return geminiScriptProvider;
  return hasAnthropic ? realScriptProvider : fixtureScriptProvider;
}

export type { ScriptProvider, GeneratedScript, ScriptScene } from "../types";
