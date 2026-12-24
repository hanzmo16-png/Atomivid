/**
 * Real multimodal vision adapter backed by the already-installed `@anthropic-ai/sdk`.
 * Confirmed standard pricing for `claude-sonnet-5`: USD 2/M input, USD 10/M output
 * (kept configurable via env vars).
 *
 * Security & cost invariants:
 * - Zero automatic retries inside the adapter (`maxRetries: 0`); `guardPaidCall()`
 *   owns ledger durability and idempotency.
 * - Explicit timeout + HTTP 401/403/429/5xx classification (`VisionProviderError`).
 * - Fails closed (`isAvailable() === false`) when `ANTHROPIC_API_KEY` is absent.
 * - Never logs API keys or raw image payloads.
 */
import {
  DEFAULT_VISION_PRICING,
  estimateVisionReviewCostUsd,
  VisionProviderError,
  type VisionPricingRates,
  type VisionProviderResult,
  type VisionReviewProvider,
} from "@/lib/video/long-form/vision-asset-review";

export type AnthropicVisionClientLike = {
  messages: {
    create(
      params: {
        model: string;
        max_tokens: number;
        messages: Array<{
          role: "user";
          content: Array<
            | { type: "image"; source: { type: "base64"; media_type: "image/jpeg" | "image/png" | "image/webp" | "image/gif"; data: string } }
            | { type: "text"; text: string }
          >;
        }>;
      },
      options?: { signal?: AbortSignal },
    ): Promise<{
      id?: string;
      model?: string;
      content: Array<{ type: string; text?: string }>;
      usage?: { input_tokens?: number; output_tokens?: number };
    }>;
  };
};

export class VisionProviderUnavailableError extends VisionProviderError {
  constructor(message: string) {
    super("not_configured", message, { billingUncertain: false });
    this.name = "VisionProviderUnavailableError";
  }
}

export type AnthropicVisionOptions = {
  apiKey?: string;
  model?: string;
  timeoutMs?: number;
  rates?: VisionPricingRates;
  clientFactory?: (apiKey: string) => Promise<AnthropicVisionClientLike>;
};

const DEFAULT_MODEL = "claude-sonnet-5";
const DEFAULT_TIMEOUT_MS = 20_000;

function parseRate(raw: string | undefined, fallback: number): number {
  const n = raw ? Number(raw) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

export function resolveAnthropicVisionPricing(env: Record<string, string | undefined> = process.env): VisionPricingRates {
  return {
    inputUsdPer1MTokens: parseRate(
      env.PRICING_VISION_INPUT_USD_PER_1M_TOKENS ?? env.PRICING_SCRIPT_INPUT_USD_PER_1M_TOKENS,
      DEFAULT_VISION_PRICING.inputUsdPer1MTokens,
    ),
    outputUsdPer1MTokens: parseRate(
      env.PRICING_VISION_OUTPUT_USD_PER_1M_TOKENS ?? env.PRICING_SCRIPT_OUTPUT_USD_PER_1M_TOKENS,
      DEFAULT_VISION_PRICING.outputUsdPer1MTokens,
    ),
  };
}

function classifyAnthropicError(err: unknown, timeoutMs: number): VisionProviderError {
  if (err instanceof VisionProviderError) return err;
  const anyErr = err as { status?: number; name?: string; message?: string } | null;
  const status = typeof anyErr?.status === "number" ? anyErr.status : undefined;
  const message = (anyErr?.message ?? String(err)).slice(0, 180);
  if (status === 401 || status === 403 || /\b(?:401|403|unauthorized|authentication_error|permission_error)\b/i.test(message)) {
    return new VisionProviderError("auth_error", `Anthropic HTTP ${status ?? "auth"}: ${message}`, { httpStatus: status, billingUncertain: false });
  }
  if (status === 429 || /\b(?:429|rate_limit)\b/i.test(message)) {
    return new VisionProviderError("rate_limited", `Anthropic HTTP 429: ${message}`, { httpStatus: 429, billingUncertain: false });
  }
  if (anyErr?.name === "TimeoutError" || anyErr?.name === "AbortError" || /\b(?:timeout|timed out|aborted)\b/i.test(message)) {
    return new VisionProviderError("timeout", `Anthropic vision timeout tras ${timeoutMs} ms`, { billingUncertain: true });
  }
  if (typeof status === "number" && status >= 500) {
    return new VisionProviderError("upstream_error", `Anthropic HTTP ${status}: ${message}`, { httpStatus: status, billingUncertain: true });
  }
  return new VisionProviderError("upstream_error", message, { httpStatus: status, billingUncertain: true });
}

async function defaultClientFactory(apiKey: string): Promise<AnthropicVisionClientLike> {
  const mod = await import("@anthropic-ai/sdk");
  const Anthropic = mod.default;
  return new Anthropic({ apiKey, maxRetries: 0 }) as unknown as AnthropicVisionClientLike;
}

export function createAnthropicVisionProvider(opts: AnthropicVisionOptions = {}): VisionReviewProvider {
  const apiKey = (opts.apiKey ?? process.env.ANTHROPIC_API_KEY)?.trim() ?? "";
  const model = (opts.model ?? process.env.ANTHROPIC_VISION_MODEL ?? process.env.ANTHROPIC_SCRIPT_MODEL ?? DEFAULT_MODEL).trim() || DEFAULT_MODEL;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const rates = opts.rates ?? resolveAnthropicVisionPricing();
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
      let response;
      try {
        response = await client.messages.create(
          {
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
          },
          { signal: AbortSignal.timeout(timeoutMs) },
        );
      } catch (err) {
        throw classifyAnthropicError(err, timeoutMs);
      }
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
