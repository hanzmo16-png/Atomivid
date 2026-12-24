/**
 * Controlled fallback multimodal vision adapter using the Gemini REST API
 * already followed in this repository (`src/lib/providers/video-gen/veo.ts`).
 *
 * Zero new npm dependencies. Fails closed when neither GEMINI_API_KEY nor
 * VEO_API_KEY is configured. Never retries inside the adapter. Never logs keys.
 */
import {
  estimateVisionReviewCostUsd,
  VisionProviderError,
  type VisionPricingRates,
  type VisionProviderResult,
  type VisionReviewProvider,
} from "@/lib/video/long-form/vision-asset-review";

export type GeminiVisionOptions = {
  apiKey?: string;
  apiBase?: string;
  model?: string;
  timeoutMs?: number;
  rates?: VisionPricingRates;
  fetchImpl?: typeof fetch;
};

/**
 * `gemini-2.5-flash` was deprecated by Google AI Studio on Dec 1, 2026.
 * Official replacement at identical $0.30/$2.50 per 1M tokens: `gemini-3.5-flash-lite`
 * (~560 tokens per input image; configurable via `GEMINI_VISION_MODEL`).
 */
const DEFAULT_MODEL = "gemini-3.5-flash-lite";
const DEFAULT_BASE = "https://generativelanguage.googleapis.com/v1beta";
const DEFAULT_TIMEOUT_MS = 20_000;
/** Official standard pricing for `gemini-3.5-flash-lite` (USD 0.30/M in, USD 2.50/M out). */
export const DEFAULT_GEMINI_VISION_PRICING: VisionPricingRates = {
  inputUsdPer1MTokens: 0.3,
  outputUsdPer1MTokens: 2.5,
};

function parseRate(raw: string | undefined, fallback: number): number {
  const n = raw ? Number(raw) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

export function resolveGeminiVisionPricing(env: Record<string, string | undefined> = process.env): VisionPricingRates {
  return {
    inputUsdPer1MTokens: parseRate(env.PRICING_GEMINI_VISION_INPUT_USD_PER_1M_TOKENS, DEFAULT_GEMINI_VISION_PRICING.inputUsdPer1MTokens),
    outputUsdPer1MTokens: parseRate(env.PRICING_GEMINI_VISION_OUTPUT_USD_PER_1M_TOKENS, DEFAULT_GEMINI_VISION_PRICING.outputUsdPer1MTokens),
  };
}

function classifyGeminiStatus(status: number, message: string): VisionProviderError {
  if (status === 401 || status === 403) {
    return new VisionProviderError("auth_error", `Gemini HTTP ${status}: ${message}`, { httpStatus: status, billingUncertain: false });
  }
  if (status === 429) {
    return new VisionProviderError("rate_limited", `Gemini HTTP 429: ${message}`, { httpStatus: 429, billingUncertain: false });
  }
  if (status >= 500) {
    return new VisionProviderError("upstream_error", `Gemini HTTP ${status}: ${message}`, { httpStatus: status, billingUncertain: true });
  }
  return new VisionProviderError("invalid_response", `Gemini HTTP ${status}: ${message}`, { httpStatus: status, billingUncertain: false });
}

export function createGeminiVisionProvider(opts: GeminiVisionOptions = {}): VisionReviewProvider {
  const apiKey = (opts.apiKey ?? process.env.GEMINI_API_KEY ?? process.env.VEO_API_KEY)?.trim() ?? "";
  const apiBase = (opts.apiBase ?? process.env.GEMINI_VISION_API_BASE ?? process.env.VEO_API_BASE ?? DEFAULT_BASE).replace(/\/$/, "");
  const model = (opts.model ?? process.env.GEMINI_VISION_MODEL ?? DEFAULT_MODEL).trim() || DEFAULT_MODEL;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const rates = opts.rates ?? resolveGeminiVisionPricing();
  const fetchImpl = opts.fetchImpl ?? fetch;

  return {
    name: "gemini",
    model,
    isAvailable: () => apiKey.length > 0,
    async reviewImage(input): Promise<VisionProviderResult> {
      if (!apiKey) {
        throw new VisionProviderError("not_configured", "GEMINI_API_KEY/VEO_API_KEY no configurada para visión multimodal", {
          billingUncertain: false,
        });
      }
      const url = `${apiBase}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      let res: Response;
      try {
        res = await fetchImpl(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            contents: [
              {
                parts: [
                  {
                    inline_data: {
                      mime_type: input.image.mimeType,
                      data: input.image.buffer.toString("base64"),
                    },
                  },
                  { text: input.prompt },
                ],
              },
            ],
            generationConfig: {
              maxOutputTokens: input.maxTokens,
              temperature: 0,
              responseMimeType: "application/json",
            },
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        const isTimeout =
          err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError" || /timeout|aborted/i.test(err.message));
        if (isTimeout) {
          throw new VisionProviderError("timeout", `Gemini vision timeout tras ${timeoutMs} ms`, { billingUncertain: true });
        }
        throw new VisionProviderError("upstream_error", err instanceof Error ? err.message : "Gemini network error", {
          billingUncertain: true,
        });
      }

      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
        throw classifyGeminiStatus(res.status, (body?.error?.message ?? res.statusText ?? "error").slice(0, 180));
      }

      const json = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
        modelVersion?: string;
      };
      const rawText = (json.candidates?.[0]?.content?.parts ?? [])
        .map((p) => (typeof p.text === "string" ? p.text : ""))
        .join("\n")
        .trim();
      const usage = {
        inputTokens: json.usageMetadata?.promptTokenCount ?? 0,
        outputTokens: json.usageMetadata?.candidatesTokenCount ?? 0,
      };
      return {
        rawText,
        usage,
        model: json.modelVersion ?? model,
        costUsd: estimateVisionReviewCostUsd(usage, rates),
      };
    },
  };
}
