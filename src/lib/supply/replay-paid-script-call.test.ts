// P0 2026-12-09: la continuación sin razonamiento nunca debe volver a pagar lo ya pagado con los parámetros originales.
import { test } from "node:test";
import assert from "node:assert/strict";
import { memoryLedgerStore } from "@/lib/production-intelligence/ledger";
import { memoryResultStore } from "@/lib/paid-calls/result-store";
import { guardScriptLedgerCall, replayPaidScriptCall } from "./anthropic";

const scope = { projectId: "documentary:owner:abc", intentId: "documentary", recoverLegacyOperator: false };
const PARAMS = { model: "claude-sonnet-5", max_tokens: 16000, output_config: { effort: "medium" }, system: "S", messages: [{ role: "user", content: "CONTINUACIÓN" }] };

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

test("el escritor consulta lo ya pagado ANTES de la continuación sin razonamiento (fuente)", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync("src/lib/video/long-form/documentary-script.ts", "utf8");
  const i = src.indexOf("replayPaidScriptCall)<WriterMessage>(writerParams(system, prompt))");
  const j = src.indexOf("paid ?? send(writerParamsWithoutThinking(system, prompt))");
  assert.ok(i > 0 && j > i, "primero lo pagado con parámetros originales; solo si no existe, la llamada nueva sin razonamiento");
});
