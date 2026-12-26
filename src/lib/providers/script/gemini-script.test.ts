import test from "node:test";
import assert from "node:assert/strict";
import {
  createGeminiScriptSender,
  DEFAULT_GEMINI_SCRIPT_MODEL,
  estimateGeminiScriptCostUsd,
  GeminiScriptError,
  resolveGeminiScriptPricing,
  resolveScriptProvider,
} from "./gemini-script";

test("Gemini script provider requires independent GEMINI_API_KEY and never falls back to VEO_API_KEY or ANTHROPIC_API_KEY", async () => {
  const sender = createGeminiScriptSender({
    env: { VEO_API_KEY: "SYNTH_VEO_KEY", ANTHROPIC_API_KEY: "SYNTH_ANTHROPIC_KEY" },
    fetchImpl: async () => {
      throw new Error("must not call fetch without GEMINI_API_KEY");
    },
  });
  await assert.rejects(
    () => sender({ max_tokens: 512, messages: [{ role: "user", content: "hola" }] }),
    (err: unknown) => err instanceof Error && err.message.includes("GEMINI_API_KEY"),
  );

  // Strict Gemini-first: entertainment mode ALWAYS selects gemini (never falls back to Anthropic even if ANTHROPIC_API_KEY or VEO_API_KEY is present!)
  assert.equal(resolveScriptProvider({ styleMode: "entertainment", env: { VEO_API_KEY: "SYNTH_VEO_KEY", ANTHROPIC_API_KEY: "SYNTH_ANTHROPIC_KEY" } }), "gemini");
  assert.equal(resolveScriptProvider({ styleMode: "entertainment", env: { GEMINI_API_KEY: "SYNTH_GEM_KEY" } }), "gemini");
  assert.equal(resolveScriptProvider({ styleMode: "documentary", env: { GEMINI_API_KEY: "SYNTH_GEM_KEY" } }), "anthropic");
  assert.equal(resolveScriptProvider({ styleMode: "documentary", env: { SCRIPT_PROVIDER: "gemini" } }), "gemini");
  assert.equal(resolveScriptProvider({ styleMode: "entertainment", env: { SCRIPT_PROVIDER: "anthropic", GEMINI_API_KEY: "SYNTH_GEM_KEY" } }), "anthropic");
});

test("Gemini script sender authenticates via x-goog-api-key header (never query string) and bills thinking tokens", async () => {
  let seenUrl = "";
  let seenHeaders: HeadersInit | undefined;
  const seen: { body: Record<string, unknown> | null } = { body: null };
  const synthKey = "SYNTH_GEMINI_KEY_001";

  const sender = createGeminiScriptSender({
    apiKey: synthKey,
    fetchImpl: async (url, init) => {
      seenUrl = String(url);
      seenHeaders = init?.headers;
      seen.body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          modelVersion: "gemini-3.5-flash-lite",
          candidates: [{ finishReason: "STOP", content: { parts: [{ text: '{"ok":true}' }] } }],
          usageMetadata: { promptTokenCount: 10000, candidatesTokenCount: 6000, thoughtsTokenCount: 1000 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });

  const res = await sender({
    max_tokens: 4000,
    system: "Escribe en modo entretenimiento.",
    messages: [{ role: "user", content: "Tema: La señal" }],
    responseMimeType: "application/json",
  });

  assert.ok(!seenUrl.includes("key="), "API key must never appear in request URL");
  assert.ok(!seenUrl.includes(synthKey), "API key must never appear in request URL");
  assert.equal((seenHeaders as Record<string, string>)["x-goog-api-key"], synthKey);
  assert.equal(seen.body?.systemInstruction !== undefined, true);
  assert.equal(res.stop_reason, "end_turn");
  assert.equal(res.content[0].text, '{"ok":true}');
  assert.equal(res.usage.input_tokens, 10000);
  assert.equal(res.usage.output_tokens, 7000); // 6000 + 1000 thinking
  assert.equal(res.model, DEFAULT_GEMINI_SCRIPT_MODEL);
  // 10k * $0.30/M + 7k * $2.50/M = 0.003 + 0.0175 = 0.0205
  assert.equal(res.costUsd, 0.0205);
});

test("Gemini script pricing uses post-Jan-1-2027 rate for gemini-3.8-flash and respects env overrides", () => {
  const flash38 = resolveGeminiScriptPricing("gemini-3.8-flash", {});
  assert.deepEqual(flash38, { inputUsdPer1MTokens: 1.5, outputUsdPer1MTokens: 7.5 });
  // 20k in / 14k out => 0.03 + 0.105 = 0.135
  assert.equal(estimateGeminiScriptCostUsd({ input_tokens: 20_000, output_tokens: 14_000 }, flash38), 0.135);

  const override = resolveGeminiScriptPricing("gemini-3.5-flash-lite", {
    PRICING_GEMINI_SCRIPT_INPUT_USD_PER_1M_TOKENS: "0.5",
    PRICING_GEMINI_SCRIPT_OUTPUT_USD_PER_1M_TOKENS: "3",
  });
  assert.deepEqual(override, { inputUsdPer1MTokens: 0.5, outputUsdPer1MTokens: 3 });
});

test("Gemini script sender classifies HTTP errors and redacts synthetic tokens/keys from error text", async () => {
  const synthJwt = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJzeW50aCJ9.SYNTH_ERR_SIG";
  const makeSender = (status: number, body: string) =>
    createGeminiScriptSender({
      apiKey: "SYNTH_KEY",
      fetchImpl: async () => new Response(body, { status }),
    });

  await assert.rejects(
    () => makeSender(401, `bad key ?token=${synthJwt}`).call(null, { max_tokens: 256, messages: [{ role: "user", content: "x" }] }),
    (err: unknown) =>
      err instanceof GeminiScriptError &&
      err.kind === "auth_error" &&
      err.billingUncertain === false &&
      !err.message.includes("SYNTH_ERR_SIG"),
  );

  await assert.rejects(
    () => makeSender(429, "quota exceeded")({ max_tokens: 256, messages: [{ role: "user", content: "x" }] }),
    (err: unknown) => err instanceof GeminiScriptError && err.kind === "rate_limited" && err.billingUncertain === false,
  );

  await assert.rejects(
    () => makeSender(503, "upstream down")({ max_tokens: 256, messages: [{ role: "user", content: "x" }] }),
    (err: unknown) => err instanceof GeminiScriptError && err.kind === "upstream_error" && err.billingUncertain === true,
  );
});
