// P0 2026-12-09 / Fase 8: la continuación sin razonamiento nunca debe volver a pagar lo ya pagado con los parámetros originales.
// Verifica tanto la compatibilidad heredada (Anthropic) como el motor principal actual (Gemini), con aislamiento estricto de ledgers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { memoryLedgerStore } from "@/lib/production-intelligence/ledger";
import { memoryResultStore } from "@/lib/paid-calls/result-store";
import { guardScriptLedgerCall, replayPaidScriptCall } from "./anthropic";
import { guardGeminiLedgerCall, replayPaidGeminiCall } from "./gemini";

const scope = { projectId: "documentary:owner:abc", intentId: "documentary", recoverLegacyOperator: false };
const geminiScope = { projectId: "documentary:owner:abc", intentId: "documentary" };
const PARAMS = { model: "claude-sonnet-5", max_tokens: 16000, output_config: { effort: "medium" }, system: "S", messages: [{ role: "user", content: "CONTINUACIÓN" }] };
const GEMINI_PARAMS = { model: "gemini-3.8-flash", max_tokens: 24000, system: "S", messages: [{ role: "user", content: "CONTINUACIÓN" }] };

test("una respuesta ya pagada con los parámetros exactos se devuelve sin reservar ni llamar; otra huella da null", async () => {
  const store = memoryLedgerStore(), results = memoryResultStore();
  let calls = 0;
  const paid = await guardScriptLedgerCall<{ stop_reason: string }>({ store, results }, scope, PARAMS, 0.5, () => 0.1, async () => { calls++; return { stop_reason: "end_turn" }; });
  assert.equal(calls, 1);
  assert.deepEqual(paid.result, { stop_reason: "end_turn" });
  const writes = store.writes;
  const again = await replayPaidScriptCall<{ stop_reason: string }>(PARAMS, { store, results, guard: true, scope });
  assert.deepEqual(again, { stop_reason: "end_turn" });
  assert.equal(store.writes, writes, "solo lectura: ninguna reserva ni escritura");
  const { output_config: _e, ...noThinking } = PARAMS; void _e;
  assert.equal(await replayPaidScriptCall({ ...noThinking, thinking: { type: "disabled" } }, { store, results, guard: true, scope }), null);
  assert.equal(await replayPaidScriptCall(PARAMS, { store, results, guard: true, scope: { ...scope, projectId: "documentary:owner:otro" } }), null, "otro proyecto");
  assert.equal(await replayPaidScriptCall(PARAMS, { store, results, guard: false, scope }), null, "sin guardia (desarrollo)");
});

test("Gemini reutiliza respuestas previamente pagadas sin nuevas llamadas ni escrituras y evita cobros duplicados al reintentar", async () => {
  const store = memoryLedgerStore(), results = memoryResultStore();
  let calls = 0;
  const invoke = async () => { calls++; return { text: "guion-gemini-pagado", stop_reason: "end_turn" }; };

  // Sin respuesta previa -> replay devuelve null y permite una sola generación bajo la guarda.
  const before = await replayPaidGeminiCall<{ text: string; stop_reason: string }>(GEMINI_PARAMS, { store, results, guard: true, scope: geminiScope });
  assert.equal(before, null);

  const first = await guardGeminiLedgerCall({ store, results }, geminiScope, GEMINI_PARAMS, 0.4, () => 0.08, invoke);
  assert.equal(calls, 1);
  assert.deepEqual(first.result, { text: "guion-gemini-pagado", stop_reason: "end_turn" });

  // Replay de respuesta ya pagada: cero llamadas y cero escrituras en ledger.
  const writesAfterCommit = store.writes;
  const replayed = await replayPaidGeminiCall<{ text: string; stop_reason: string }>(GEMINI_PARAMS, { store, results, guard: true, scope: geminiScope });
  assert.deepEqual(replayed, { text: "guion-gemini-pagado", stop_reason: "end_turn" });
  assert.equal(calls, 1, "no debe volver a llamar al proveedor");
  assert.equal(store.writes, writesAfterCommit, "replay solo lectura: ninguna escritura adicional");

  // Reintento a través de guardGeminiLedgerCall: reutiliza sin duplicar cargos ni llamadas.
  const retried = await guardGeminiLedgerCall({ store, results }, geminiScope, GEMINI_PARAMS, 0.4, () => 0.08, invoke);
  assert.equal(calls, 1, "reintento no duplica llamada ni cargo");
  assert.deepEqual(retried.result, { text: "guion-gemini-pagado", stop_reason: "end_turn" });

  // Otro proyecto no accede a la respuesta pagada.
  assert.equal(
    await replayPaidGeminiCall(GEMINI_PARAMS, { store, results, guard: true, scope: { ...geminiScope, projectId: "documentary:owner:otro" } }),
    null,
  );
  // Sin guardia activa devuelve null (comportamiento seguro en desarrollo).
  assert.equal(await replayPaidGeminiCall(GEMINI_PARAMS, { store, results, guard: false, scope: geminiScope }), null);
});

test("los registros de Gemini y Anthropic permanecen estrictamente aislados incluso con parámetros y proyecto idénticos", async () => {
  const sharedStore = memoryLedgerStore(), sharedResults = memoryResultStore();
  const SHARED_PARAMS = { model: "shared-model", max_tokens: 8000, system: "S", messages: [{ role: "user", content: "MISMO PROMPT" }] };

  await guardGeminiLedgerCall({ store: sharedStore, results: sharedResults }, geminiScope, SHARED_PARAMS, 0.3, () => 0.05, async () => ({ provider: "gemini" }));
  assert.deepEqual(
    await replayPaidGeminiCall(SHARED_PARAMS, { store: sharedStore, results: sharedResults, guard: true, scope: geminiScope }),
    { provider: "gemini" },
  );
  assert.equal(
    await replayPaidScriptCall(SHARED_PARAMS, { store: sharedStore, results: sharedResults, guard: true, scope }),
    null,
    "Anthropic no debe leer ni reutilizar operaciones comprometidas en el ledger de Gemini",
  );

  const sharedStore2 = memoryLedgerStore(), sharedResults2 = memoryResultStore();
  await guardScriptLedgerCall({ store: sharedStore2, results: sharedResults2 }, scope, SHARED_PARAMS, 0.3, () => 0.05, async () => ({ provider: "anthropic" }));
  assert.equal(
    await replayPaidGeminiCall(SHARED_PARAMS, { store: sharedStore2, results: sharedResults2, guard: true, scope: geminiScope }),
    null,
    "Gemini no debe leer ni reutilizar operaciones comprometidas en el ledger de Anthropic",
  );
});

test("un error al consultar el ledger financiero falla cerrado y no permite generar indiscriminadamente", async () => {
  const failingStore = {
    async get() {
      throw new Error("ledger read unavailable");
    },
  };
  const results = memoryResultStore();
  let generated = 0;

  await assert.rejects(
    async () => {
      const paid = await replayPaidGeminiCall(GEMINI_PARAMS, { store: failingStore, results, guard: true, scope: geminiScope });
      if (!paid) generated++;
    },
    /ledger read unavailable/,
  );
  assert.equal(generated, 0, "un fallo de consulta financiera nunca debe disparar una generación nueva");
});

test("el escritor consulta lo ya pagado del proveedor activo ANTES de la continuación sin razonamiento (fuente)", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync("src/lib/video/long-form/documentary-script.ts", "utf8");
  const selector = 'const replay = input.replayPaid ?? (scriptProvider === "gemini" ? replayPaidGeminiCall : replayPaidScriptCall);';
  const call = "const paid = await replay<WriterMessage>(writerParams(system, prompt));";
  const fallback = "return paid ?? send(writerParamsWithoutThinking(system, prompt));";
  const i = src.indexOf(selector);
  const j = src.indexOf(call);
  const k = src.indexOf(fallback);
  assert.ok(i > 0 && j > i && k > j, "primero selecciona el replay del proveedor activo, luego consulta lo pagado con parámetros originales, y solo si es null ejecuta la continuación sin razonamiento");
});
