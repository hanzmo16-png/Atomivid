/**
 * Permanent Gemini-first script provider using the Google Gemini REST API (`generateContent`).
 *
 * Security & architecture guarantees:
 * - Zero new npm dependencies (pure `fetch`).
 * - Strictly independent credential: reads ONLY `GEMINI_API_KEY` (never falls back to
 *   `VEO_API_KEY` or `ANTHROPIC_API_KEY`). Fails closed when missing.
 * - Sends the credential exclusively via `x-goog-api-key` HTTP header (never `?key=...` in the URL).
 * - Sanitizes every error message with `redactSignedUrl` so no key/token/JWT reaches logs.
 * - Returns an Anthropic-compatible `WriterMessage` shape so `documentary-script.ts` reuses its
 *   entire V6 editorial, narrative, fragment, and visual-planning pipeline without duplication.
 */
import { redactSignedUrl } from "@/lib/delivery/review-stream";
import { MissingEnvVarError } from "@/lib/env-errors";

export const DEFAULT_GEMINI_SCRIPT_MODEL = "gemini-3.5-flash-lite";
const DEFAULT_GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta";
const DEFAULT_TIMEOUT_MS = 240_000;

export type GeminiScriptPricingRates = {
  inputUsdPer1MTokens: number;
  outputUsdPer1MTokens: number;
};

/**
 * Verified Dec 2026 standard paid rates (USD per 1M tokens).
 * - `gemini-3.5-flash-lite`: $0.30 in / $2.50 out.
 * - `gemini-3.8-flash`: conservative post-Jan-1-2027 rate ($1.50 in / $7.50 out).
 */
export const GEMINI_SCRIPT_KNOWN_RATES: Record<string, GeminiScriptPricingRates> = {
  "gemini-3.5-flash-lite": { inputUsdPer1MTokens: 0.3, outputUsdPer1MTokens: 2.5 },
  "gemini-3.8-flash": { inputUsdPer1MTokens: 1.5, outputUsdPer1MTokens: 7.5 },
};

export type GeminiScriptErrorKind =
  | "not_configured"
  | "auth_error"
  | "rate_limited"
  | "upstream_error"
  | "timeout"
  | "invalid_response";

export class GeminiScriptError extends Error {
  readonly kind: GeminiScriptErrorKind;
  readonly httpStatus?: number;
  readonly billingUncertain: boolean;

  constructor(
    kind: GeminiScriptErrorKind,
    message: string,
    opts: { httpStatus?: number; billingUncertain?: boolean } = {},
  ) {
    super(redactSignedUrl(message));
    this.name = "GeminiScriptError";
    this.kind = kind;
    this.httpStatus = opts.httpStatus;
    this.billingUncertain = opts.billingUncertain ?? false;
  }
}

export type ScriptProviderKind = "gemini" | "anthropic";

export type GeminiScriptMessage = {
  role: "user" | "assistant";
  content: string;
};

export type GeminiWriterResult = {
  stop_reason: "end_turn" | "max_tokens" | null;
  content: Array<{ type: "text"; text: string }>;
  usage: { input_tokens: number; output_tokens: number };
  model: string;
  costUsd: number;
};

export type GeminiScriptCallParams = {
  model?: string;
  max_tokens: number;
  system?: string;
  messages: GeminiScriptMessage[];
  temperature?: number;
  responseMimeType?: "application/json" | "text/plain";
};

function parsePositiveRate(raw: string | undefined, fallback: number): number {
  const n = raw ? Number(raw) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

export function resolveGeminiScriptModel(env: Record<string, string | undefined> = process.env): string {
  const m = env.GEMINI_SCRIPT_MODEL?.trim();
  return m || DEFAULT_GEMINI_SCRIPT_MODEL;
}

export function resolveGeminiScriptPricing(
  model: string = resolveGeminiScriptModel(),
  env: Record<string, string | undefined> = process.env,
): GeminiScriptPricingRates {
  const known = GEMINI_SCRIPT_KNOWN_RATES[model] ?? GEMINI_SCRIPT_KNOWN_RATES[DEFAULT_GEMINI_SCRIPT_MODEL];
  return {
    inputUsdPer1MTokens: parsePositiveRate(env.PRICING_GEMINI_SCRIPT_INPUT_USD_PER_1M_TOKENS, known.inputUsdPer1MTokens),
    outputUsdPer1MTokens: parsePositiveRate(env.PRICING_GEMINI_SCRIPT_OUTPUT_USD_PER_1M_TOKENS, known.outputUsdPer1MTokens),
  };
}

export function estimateGeminiScriptCostUsd(
  usage: { input_tokens: number; output_tokens: number },
  rates: GeminiScriptPricingRates,
): number {
  const raw =
    (Math.max(0, usage.input_tokens) / 1_000_000) * rates.inputUsdPer1MTokens +
    (Math.max(0, usage.output_tokens) / 1_000_000) * rates.outputUsdPer1MTokens;
  return Math.round(raw * 1e6) / 1e6;
}

/**
 * Selects the script provider strictly and deterministically:
 * - `SCRIPT_PROVIDER=gemini` -> always Gemini (fails closed without `GEMINI_API_KEY`, never calls Anthropic).
 * - `SCRIPT_PROVIDER=anthropic` -> always Anthropic.
 * - Unset + `styleMode === "entertainment"` -> strict Gemini-first (`"gemini"`; fails closed without
 *   `GEMINI_API_KEY` — NEVER silently falls back to Anthropic!).
 * - Unset + legacy `"documentary"` -> Anthropic (preserves legacy callers and tests).
 */
export function resolveScriptProvider(
  opts: { styleMode?: "documentary" | "entertainment"; env?: Record<string, string | undefined> } = {},
): ScriptProviderKind {
  const env = opts.env ?? process.env;
  const explicit = env.SCRIPT_PROVIDER?.trim().toLowerCase();
  if (explicit === "gemini") return "gemini";
  if (explicit === "anthropic") return "anthropic";
  if (opts.styleMode === "entertainment") {
    return "gemini";
  }
  return "anthropic";
}

function classifyHttpStatus(status: number, bodyText: string): GeminiScriptError {
  const snippet = redactSignedUrl(bodyText).slice(0, 300);
  if (status === 401 || status === 403) {
    return new GeminiScriptError("auth_error", `Gemini HTTP ${status}: ${snippet}`, { httpStatus: status, billingUncertain: false });
  }
  if (status === 429) {
    return new GeminiScriptError("rate_limited", `Gemini HTTP 429: ${snippet}`, { httpStatus: 429, billingUncertain: false });
  }
  if (status >= 500) {
    return new GeminiScriptError("upstream_error", `Gemini HTTP ${status}: ${snippet}`, { httpStatus: status, billingUncertain: true });
  }
  return new GeminiScriptError("invalid_response", `Gemini HTTP ${status}: ${snippet}`, { httpStatus: status, billingUncertain: false });
}

export function createGeminiScriptSender(opts: {
  apiKey?: string;
  apiBase?: string;
  model?: string;
  timeoutMs?: number;
  rates?: GeminiScriptPricingRates;
  fetchImpl?: typeof fetch;
  env?: Record<string, string | undefined>;
} = {}) {
  const env = opts.env ?? process.env;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  return async function sendGeminiScript(params: GeminiScriptCallParams): Promise<GeminiWriterResult> {
    // Strictly independent credential: NEVER fall back to VEO_API_KEY or ANTHROPIC_API_KEY.
    const apiKey = (opts.apiKey ?? env.GEMINI_API_KEY)?.trim() ?? "";
    if (!apiKey) {
      throw new MissingEnvVarError("GEMINI_API_KEY");
    }

    const model = (params.model?.trim() || opts.model?.trim() || resolveGeminiScriptModel(env));
    const apiBase = (opts.apiBase ?? env.GEMINI_SCRIPT_API_BASE ?? DEFAULT_GEMINI_API_BASE).replace(/\/$/, "");
    const rates = opts.rates ?? resolveGeminiScriptPricing(model, env);
    const url = `${apiBase}/models/${encodeURIComponent(model)}:generateContent`;

    const contents = params.messages.map((m) => ({
      role: m.role === "assistant" ? "model" : "user",
      parts: [{ text: typeof m.content === "string" ? m.content : String(m.content ?? "") }],
    }));

    const payload: Record<string, unknown> = {
      contents,
      generationConfig: {
        maxOutputTokens: Math.max(128, Math.floor(params.max_tokens)),
        ...(model === "gemini-3.8-flash"
          ? { thinkingConfig: { thinkingLevel: "LOW" } }
          : params.temperature !== undefined
            ? { temperature: params.temperature }
            : {}),
        ...(params.responseMimeType ? { responseMimeType: params.responseMimeType } : {}),
      },
      ...(params.system ? { systemInstruction: { parts: [{ text: params.system }] } } : {}),
    };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res: Response;
    try {
      res = await fetchImpl(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
    } catch (err) {
      if ((err as { name?: string })?.name === "AbortError") {
        throw new GeminiScriptError("timeout", `Gemini timeout after ${timeoutMs}ms`, { billingUncertain: true });
      }
      throw new GeminiScriptError(
        "upstream_error",
        `Gemini network error: ${err instanceof Error ? err.message : String(err)}`,
        { billingUncertain: true },
      );
    } finally {
      clearTimeout(timer);
    }

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw classifyHttpStatus(res.status, text);
    }

    let json: {
      modelVersion?: string;
      candidates?: Array<{
        finishReason?: string;
        content?: { parts?: Array<{ text?: string }> };
      }>;
      usageMetadata?: {
        promptTokenCount?: number;
        candidatesTokenCount?: number;
        thoughtsTokenCount?: number;
      };
    };
    try {
      json = (await res.json()) as typeof json;
    } catch {
      throw new GeminiScriptError("invalid_response", "Gemini returned non-JSON response", { billingUncertain: true });
    }

    const cand = json.candidates?.[0];
    const text = (cand?.content?.parts ?? []).map((p) => p.text ?? "").join("").trim();
    if (!text) {
      throw new GeminiScriptError("invalid_response", "Gemini returned empty script text", { billingUncertain: true });
    }

    const input_tokens = Number(json.usageMetadata?.promptTokenCount ?? 0);
    // Google bills thinking tokens at output token rates.
    const output_tokens =
      Number(json.usageMetadata?.candidatesTokenCount ?? 0) + Number(json.usageMetadata?.thoughtsTokenCount ?? 0);
    const usage = { input_tokens, output_tokens };
    const stop_reason: "end_turn" | "max_tokens" = cand?.finishReason === "MAX_TOKENS" ? "max_tokens" : "end_turn";

    return {
      stop_reason,
      content: [{ type: "text", text }],
      usage,
      model: json.modelVersion?.trim() || model,
      costUsd: estimateGeminiScriptCostUsd(usage, rates),
    };
  };
}

export type GeminiGroundingMetadata = {
  groundingChunks?: Array<{ web?: { uri?: string; title?: string } }>;
  groundingSupports?: Array<{
    segment?: { text?: string; startIndex?: number; endIndex?: number };
    groundingChunkIndices?: number[];
  }>;
};

export type GeminiGroundedResearchResult = GeminiWriterResult & {
  groundingMetadata?: GeminiGroundingMetadata;
};

/**
 * Calls Google Gemini with native `google_search` grounding for documentary evidence research.
 * Strictly independent credential (`GEMINI_API_KEY` via `x-goog-api-key` header).
 */
export function createGeminiGroundedResearchSender(opts: {
  apiKey?: string;
  apiBase?: string;
  model?: string;
  timeoutMs?: number;
  rates?: GeminiScriptPricingRates;
  fetchImpl?: typeof fetch;
  env?: Record<string, string | undefined>;
} = {}) {
  const env = opts.env ?? process.env;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  return async function sendGeminiGroundedResearch(params: GeminiScriptCallParams): Promise<GeminiGroundedResearchResult> {
    const apiKey = (opts.apiKey ?? env.GEMINI_API_KEY)?.trim() ?? "";
    if (!apiKey) throw new MissingEnvVarError("GEMINI_API_KEY");

    const model = params.model?.trim() || opts.model?.trim() || resolveGeminiScriptModel(env);
    const apiBase = (opts.apiBase ?? env.GEMINI_SCRIPT_API_BASE ?? DEFAULT_GEMINI_API_BASE).replace(/\/$/, "");
    const rates = opts.rates ?? resolveGeminiScriptPricing(model, env);
    const url = `${apiBase}/models/${encodeURIComponent(model)}:generateContent`;

    const payload: Record<string, unknown> = {
      contents: params.messages.map((m) => ({
        role: m.role === "assistant" ? "model" : "user",
        parts: [{ text: typeof m.content === "string" ? m.content : String(m.content ?? "") }],
      })),
      tools: [{ google_search: {} }],
      generationConfig: {
        maxOutputTokens: Math.max(256, Math.floor(params.max_tokens)),
        ...(params.temperature !== undefined ? { temperature: params.temperature } : {}),
      },
      ...(params.system ? { systemInstruction: { parts: [{ text: params.system }] } } : {}),
    };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res: Response;
    try {
      res = await fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
    } catch (err) {
      if ((err as { name?: string })?.name === "AbortError") {
        throw new GeminiScriptError("timeout", `Gemini research timeout after ${timeoutMs}ms`, { billingUncertain: true });
      }
      throw new GeminiScriptError(
        "upstream_error",
        `Gemini research network error: ${err instanceof Error ? err.message : String(err)}`,
        { billingUncertain: true },
      );
    } finally {
      clearTimeout(timer);
    }

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw classifyHttpStatus(res.status, text);
    }

    let json: {
      modelVersion?: string;
      candidates?: Array<{
        finishReason?: string;
        content?: { parts?: Array<{ text?: string }> };
        groundingMetadata?: GeminiGroundingMetadata;
      }>;
      usageMetadata?: {
        promptTokenCount?: number;
        candidatesTokenCount?: number;
        thoughtsTokenCount?: number;
      };
    };
    try {
      json = (await res.json()) as typeof json;
    } catch {
      throw new GeminiScriptError("invalid_response", "Gemini research returned non-JSON response", { billingUncertain: true });
    }

    const cand = json.candidates?.[0];
    const text = (cand?.content?.parts ?? []).map((p) => p.text ?? "").join("").trim();
    const input_tokens = Number(json.usageMetadata?.promptTokenCount ?? 0);
    const output_tokens =
      Number(json.usageMetadata?.candidatesTokenCount ?? 0) + Number(json.usageMetadata?.thoughtsTokenCount ?? 0);
    const usage = { input_tokens, output_tokens };
    const stop_reason: "end_turn" | "max_tokens" = cand?.finishReason === "MAX_TOKENS" ? "max_tokens" : "end_turn";

    return {
      stop_reason,
      content: [{ type: "text", text }],
      usage,
      model: json.modelVersion?.trim() || model,
      costUsd: estimateGeminiScriptCostUsd(usage, rates),
      groundingMetadata: cand?.groundingMetadata,
    };
  };
}
