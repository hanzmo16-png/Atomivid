/** Minimal, non-secret configuration for the authenticated admin panel. */
export function scriptConfigSummary(env: Record<string, string | undefined>) {
  const safeClaude = (value: string) => /^claude-[a-z0-9.-]{1,80}$/.test(value) ? value : "Configuración no reconocida";
  const safeGemini = (value: string) => /^gemini-[a-z0-9.-]{1,80}$/.test(value) ? value : "Configuración no reconocida";
  const rate = (key: string, fallback: number) => {
    const raw = env[key];
    const parsed = Number(raw);
    return { usd: raw && Number.isFinite(parsed) ? parsed : fallback, source: raw && Number.isFinite(parsed) ? "Configurada" : "Valor predeterminado" };
  };
  const general = env.ANTHROPIC_SCRIPT_MODEL || "claude-sonnet-5";
  const geminiModel = env.GEMINI_SCRIPT_MODEL || "gemini-3.5-flash-lite";
  const explicitProvider = env.SCRIPT_PROVIDER?.trim().toLowerCase();
  const provider = explicitProvider === "gemini" || explicitProvider === "anthropic" ? explicitProvider : "auto (gemini-first estricto en entretenimiento, sin fallback a anthropic)";
  return {
    provider,
    geminiModel: safeGemini(geminiModel),
    geminiConfigured: Boolean(env.GEMINI_API_KEY?.trim()),
    shortModel: safeClaude(general),
    longModel: safeClaude(env.ANTHROPIC_LONG_FORM_SCRIPT_MODEL || general),
    longSource: env.ANTHROPIC_LONG_FORM_SCRIPT_MODEL ? "Modelo específico de documental" : env.ANTHROPIC_SCRIPT_MODEL ? "Modelo general de guion" : "Valor predeterminado",
    input: rate("PRICING_SCRIPT_INPUT_USD_PER_1M_TOKENS", 2),
    output: rate("PRICING_SCRIPT_OUTPUT_USD_PER_1M_TOKENS", 10),
  };
}
