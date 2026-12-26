/** Sonnet 5 thinks by default: leave room for reasoning plus the documentary JSON.
 * Gemini 3.5/3.8 Flash support 64k output tokens: allow 16k so 30-min 20-beat drafts complete cleanly. */
export function documentaryOutputBudget(model: string) {
  if (model === "claude-sonnet-5") return { max_tokens: 16_000, effort: "medium" as const };
  if (model === "gemini-3.8-flash") return { max_tokens: 24_000 };
  if (model.startsWith("gemini-")) return { max_tokens: 16_000 };
  return { max_tokens: 8_000 };
}
