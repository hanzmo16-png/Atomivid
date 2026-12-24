/**
 * Real multimodal vision adapter backed by the already-installed `@anthropic-ai/sdk`.
 *
 * Security & cost invariants:
 * - Zero automatic retries inside the adapter (`maxRetries: 0`); `guardPaidCall()`
 *   owns ledger durability and idempotency.
 * - Fails closed (`isAvailable() === false`) when `ANTHROPIC_API_KEY` is absent.
 * - Never logs API keys or raw image payloads.
 * - Supports `clientFactory` injection for 100% offline unit tests (USD 0).
 */
import {
  DEFAULT_VISION_PRICING,
  estimateVisionReviewCostUsd,
  type VisionPricingRates,
  type VisionProviderResult,
  type VisionReviewProvider,
} from "@/lib/video/long-form/vision-asset-review";

export type AnthropicVisionClientLike = {
  messages: {
    create(params: {
      model: string;
      max_tokens: number;
      messages: Array<{
        role: "user";
        content: Array<
          | { type: "image"; source: { type: "base64"; media_type: "image/jpeg" | "image/png" | "image/webp" | "image/gif"; data: string } }
          | { type: "text"; text: string }
        >;
      }>;
    }): Promise<{
      id?: string;
      model?: string;
      content: Array<{ type: string; text?: string }>;
      usage?: { input_tokens?: number; output_tokens?: number };
    }>;
  };
};

export class VisionProviderUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VisionProviderUnavailableError";
  }
}

export type AnthropicVisionOptions = {
  apiKey?: string;
  model?: string;
  rates?: VisionPricingRates;
  clientFactory?: (apiKey: string) => Promise<AnthropicVisionClientLike>;
};

const DEFAULT_MODEL = "claude-sonnet-5";

function rateFromEnv(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

export function resolveAnthropicVisionPricing(env: Record<string, string | undefined> = process.env): VisionPricingRates {
  const inputRaw = env.PRICING_VISION_INPUT_USD_PER_1M_TOKENS ?? env.PRICING_SCRIPT_INPUT_USD_PER_1M_TOKENS;
  const outputRaw = env.PRICING_VISION_OUTPUT_USD_PER_1M_TOKENS ?? env.PRICING_SCRIPT_OUTPUT_USD_PER_1M_TOKENS;
  const parse = (v: string | undefined, fb: number) => {
    const n = v ? Number(v) : NaN;
    return Number.isFinite(n) && n >= 0 ? n : fb;
  };
  return {
    inputUsdPer1MTokens: parse(inputRaw, DEFAULT_VISION_PRICING.inputUsdPer1MTokens),
    outputUsdPer1MTokens: parse(outputRaw, DEFAULT_VISION_PRICING.outputUsdPer1MTokens),
  };
}

async function defaultClientFactory(apiKey: string): Promise<AnthropicVisionClientLike> {
  const mod = await import("@anthropic-ai/sdk");
  const Anthropic = mod.default;
  return new Anthropic({ apiKey, maxRetries: 0 }) as unknown as AnthropicVisionClientLike;
}

export function createAnthropicVisionProvider(opts: AnthropicVisionOptions = {}): VisionReviewProvider {
  const apiKey = (opts.apiKey ?? process.env.ANTHROPIC_API_KEY)?.trim() ?? "";
  const model = (opts.model ?? process.env.ANTHROPIC_VISION_MODEL ?? process.env.ANTHROPIC_SCRIPT_MODEL ?? DEFAULT_MODEL).trim() || DEFAULT_MODEL;
  const rates = opts.rates ?? {
    inputUsdPer1MTokens: rateFromEnv("PRICING_VISION_INPUT_USD_PER_1M_TOKENS", DEFAULT_VISION_PRICING.inputUsdPer1MTokens),
    outputUsdPer1MTokens: rateFromEnv("PRICING_VISION_OUTPUT_USD_PER_1M_TOKENS", DEFAULT_VISION_PRICING.outputUsdPer1MTokens),
  };
  const factory = opts.clientFactory ?? defaultClientFactory;
  let cachedClient: Promise<AnthropicVisionClientLike> | null = null;

  return {
    name: "anthropic",
    model,
    isAvailable: () => apiKey.length > 0,
    async reviewImage(input): Promise<VisionProviderResult> {
      if (!apiKey) {
        throw new VisionProviderUnavailableError("ANTHROPIC_API_KEY no configurada para validación visual multimodal");
      }
      if (!cachedClient) {
        cachedClient = factory(apiKey);
      }
      const client = await cachedClient;
      const response = await client.messages.create({
        model,
        max_tokens: input.maxTokens,
        messages: [
          {
            role: "user",
            content: [
              {
                type: "image",
                source: {
                  type: "base64",
                  media_type: input.image.mimeType,
                  data: input.image.buffer.toString("base64"),
                },
              },
              { type: "text", text: input.prompt },
            ],
          },
        ],
      });
      const rawText = (response.content ?? [])
        .filter((b) => b.type === "text" && typeof b.text === "string")
        .map((b) => b.text!)
        .join("\n")
        .trim();
      const usage = {
        inputTokens: response.usage?.input_tokens ?? 0,
        outputTokens: response.usage?.output_tokens ?? 0,
      };
      const costUsd = estimateVisionReviewCostUsd(usage, rates);
      return {
        rawText,
        usage,
        model: response.model ?? model,
        costUsd,
        ...(response.id ? { providerJobId: response.id } : {}),
      };
    },
  };
}
