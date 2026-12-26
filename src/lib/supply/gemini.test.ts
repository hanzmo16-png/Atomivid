import test from "node:test";
import assert from "node:assert/strict";
import { memoryLedgerStore } from "@/lib/production-intelligence/ledger";
import { memoryResultStore } from "@/lib/paid-calls/result-store";
import { paidCallKey, ReconciliationRequiredError } from "@/lib/paid-calls/gate";
import { ProviderRejectedError } from "@/lib/paid-calls/errors";
import { GeminiScriptError, type GeminiWriterResult } from "@/lib/providers/script/gemini-script";
import { ceilLedgerUsd } from "./anthropic-cost";
import {
  classifyGeminiError,
  geminiActualCostUsd,
  geminiReservationUsd,
  guardGeminiLedgerCall,
  replayPaidGeminiCall,
} from "./gemini";
import { DocumentaryStepYield } from "./documentary-step";

const SCOPE = { projectId: "documentary:owner-1:abc123", intentId: "documentary" };
const RATES = { inputUsdPer1MTokens: 0.3, outputUsdPer1MTokens: 2.5 };

const sampleParams = {
  model: "gemini-3.5-flash-lite",
  max_tokens: 4000,
  system: "Modo entretenimiento comercial",
  messages: [{ role: "user", content: "Tema: La señal" }],
};

const sampleResult: GeminiWriterResult = {
  stop_reason: "end_turn",
  content: [{ type: "text", text: '{"title":"La señal"}' }],
  usage: { input_tokens: 1000, output_tokens: 500 },
  model: "gemini-3.5-flash-lite",
  costUsd: 0.00155,
};

test("classifyGeminiError separates non-billed refusals from uncertain outcomes", () => {
  assert.deepEqual(classifyGeminiError(new GeminiScriptError("auth_error", "401", { httpStatus: 401 })), { kind: "rejected_final" });
  assert.deepEqual(classifyGeminiError(new GeminiScriptError("not_configured", "missing")), { kind: "rejected_final" });
  assert.deepEqual(classifyGeminiError(new GeminiScriptError("rate_limited", "429", { httpStatus: 429 })), { kind: "rejected" });
  assert.deepEqual(classifyGeminiError(new GeminiScriptError("invalid_response", "400", { httpStatus: 400, billingUncertain: false })), { kind: "rejected_final" });
  assert.deepEqual(classifyGeminiError(new GeminiScriptError("invalid_response", "bad json", { billingUncertain: true })), { kind: "uncertain" });
  assert.deepEqual(classifyGeminiError(new GeminiScriptError("upstream_error", "503", { httpStatus: 503, billingUncertain: true })), { kind: "uncertain" });
  assert.deepEqual(classifyGeminiError(new GeminiScriptError("timeout", "timeout", { billingUncertain: true })), { kind: "uncertain" });
  assert.deepEqual(classifyGeminiError(new Error("socket closed")), { kind: "uncertain" });
});

test("guardGeminiLedgerCall reserves before call, commits actual cost rounded UP, and replays COMMITTED without paying twice", async () => {
  const store = memoryLedgerStore();
  const results = memoryResultStore();
  const upper = ceilLedgerUsd(geminiReservationUsd(sampleParams, RATES));
  assert.ok(upper > sampleResult.costUsd, "reservation must conservatively exceed actual small call");

  let calls = 0;
  const invoke = async () => {
    calls += 1;
    // Provider must only run once a ledger row exists and is SUBMITTED.
    assert.equal(store.ops.size, 1);
    const [row] = [...store.ops.values()];
    assert.equal(row.status, "SUBMITTED");
    assert.equal(row.provider, "gemini");
    assert.equal(row.reservedUsd, upper);
    return sampleResult;
  };

  const first = await guardGeminiLedgerCall(
    { store, results, retryDelayMs: () => 0 },
    SCOPE,
    sampleParams,
    upper,
    (r: GeminiWriterResult) => ceilLedgerUsd(geminiActualCostUsd(RATES, r.usage, upper)),
    invoke,
  );
  assert.equal(calls, 1);
  assert.equal(first.reused, false);
  const [committed] = [...store.ops.values()];
  assert.equal(committed.status, "COMMITTED");
  assert.equal(committed.provider, "gemini");
  assert.equal(committed.committedUsd, ceilLedgerUsd(0.00155)); // 0.0016 rounded UP

  // Second attempt with identical params MUST replay from ledger without calling Gemini again.
  const second = await guardGeminiLedgerCall(
    { store, results, retryDelayMs: () => 0 },
    SCOPE,
    sampleParams,
    upper,
    (r: GeminiWriterResult) => ceilLedgerUsd(geminiActualCostUsd(RATES, r.usage, upper)),
    async () => {
      calls += 1;
      throw new Error("must not call provider on replay");
    },
  );
  assert.equal(calls, 1);
  assert.equal(second.reused, true);
  assert.deepEqual(second.result, sampleResult);

  // replayPaidGeminiCall finds the exact committed result without reserving.
  const replayed = await replayPaidGeminiCall<GeminiWriterResult>(sampleParams, { store, results, guard: true, scope: SCOPE });
  assert.deepEqual(replayed, sampleResult);
});

test("guardGeminiLedgerCall refunds HTTP 401 without retry and fences HTTP 500/timeout as RECONCILIATION_REQUIRED", async () => {
  // 401 auth error -> REFUNDED, committed_usd 0, no retry
  const authStore = memoryLedgerStore();
  const authResults = memoryResultStore();
  let authCalls = 0;
  await assert.rejects(
    () =>
      guardGeminiLedgerCall(
        { store: authStore, results: authResults, retryDelayMs: () => 0 },
        SCOPE,
        sampleParams,
        0.02,
        () => 0.01,
        async () => {
          authCalls += 1;
          throw new GeminiScriptError("auth_error", "Gemini HTTP 401", { httpStatus: 401, billingUncertain: false });
        },
      ),
    (err: unknown) => err instanceof ProviderRejectedError || err instanceof GeminiScriptError,
  );
  assert.equal(authCalls, 1);
  const [authRow] = [...authStore.ops.values()];
  assert.equal(authRow.status, "REFUNDED");
  assert.equal(authRow.committedUsd, 0);

  // 503 upstream uncertain -> RECONCILIATION_REQUIRED, retry blocked (no double charge!)
  const uncStore = memoryLedgerStore();
  const uncResults = memoryResultStore();
  let uncCalls = 0;
  await assert.rejects(
    () =>
      guardGeminiLedgerCall(
        { store: uncStore, results: uncResults, retryDelayMs: () => 0 },
        SCOPE,
        sampleParams,
        0.02,
        () => 0.01,
        async () => {
          uncCalls += 1;
          throw new GeminiScriptError("upstream_error", "Gemini HTTP 503", { httpStatus: 503, billingUncertain: true });
        },
      ),
    GeminiScriptError,
  );
  assert.equal(uncCalls, 1);
  const [uncRow] = [...uncStore.ops.values()];
  assert.equal(uncRow.status, "RECONCILIATION_REQUIRED");

  await assert.rejects(
    () =>
      guardGeminiLedgerCall(
        { store: uncStore, results: uncResults, retryDelayMs: () => 0 },
        SCOPE,
        sampleParams,
        0.02,
        () => 0.01,
        async () => {
          uncCalls += 1;
          return sampleResult;
        },
      ),
    (err: unknown) => err instanceof DocumentaryStepYield || err instanceof ReconciliationRequiredError,
  );
  assert.equal(uncCalls, 1, "must never re-submit an uncertain Gemini call");
});

test("guardGeminiLedgerCall retries HTTP 429 under distinct ordinal ledger keys and commits on success", async () => {
  const store = memoryLedgerStore();
  const results = memoryResultStore();
  let calls = 0;
  const out = await guardGeminiLedgerCall(
    { store, results, retryDelayMs: () => 0, maxRejectedRetries: 2 },
    SCOPE,
    sampleParams,
    0.02,
    (r: GeminiWriterResult) => ceilLedgerUsd(geminiActualCostUsd(RATES, r.usage, 0.02)),
    async () => {
      calls += 1;
      if (calls === 1) {
        throw new GeminiScriptError("rate_limited", "Gemini HTTP 429", { httpStatus: 429, billingUncertain: false });
      }
      return sampleResult;
    },
  );
  assert.equal(calls, 2);
  assert.equal(out.result.model, "gemini-3.5-flash-lite");
  assert.equal(store.ops.size, 2, "ordinal 0 refunded, ordinal 1 committed");
  const statuses = [...store.ops.values()].map((r) => r.status).sort();
  assert.deepEqual(statuses, ["COMMITTED", "REFUNDED"]);
  assert.ok(paidCallKey({ projectId: "p", shotId: "s", provider: "gemini", model: "m", method: "generate_script", inputFingerprint: {}, reservedUsd: 0.01 }).length > 0);
});

test("geminiActualCostUsd falls back conservatively to reservedUsd when usage is missing", () => {
  assert.equal(geminiActualCostUsd(RATES, undefined, 0.042), 0.042);
  assert.equal(geminiActualCostUsd(RATES, { input_tokens: -1, output_tokens: 10 }, 0.042), 0.042);
  assert.equal(geminiActualCostUsd(RATES, { input_tokens: 1000, output_tokens: 500 }, 0.042), 0.00155);
});
