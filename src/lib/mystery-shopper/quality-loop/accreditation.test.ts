import assert from "node:assert/strict";
import test from "node:test";
import { accreditIsolated, ISOLATED_CHECKS, type IsolatedCheckId } from "./accreditation";

const SHA = "a".repeat(40), NOW = Date.parse("2026-11-28T20:00:00Z");
const full = (id: IsolatedCheckId) => Object.fromEntries(ISOLATED_CHECKS[id].map(k => [k, true]));
const line = (id: IsolatedCheckId, over: Record<string, unknown> = {}) => JSON.stringify({ checkId: id, state: "PASS", environment: "isolated-local", sourceSha: SHA, at: "2026-11-28T19:00:00Z", facts: full(id), ...over });
const one = (jsonl: string, id: IsolatedCheckId, sha = SHA) => accreditIsolated(jsonl, { deployedSha: sha, now: NOW, checks: [id] })[0];

test("evidencia aislada completa, fresca y del SHA desplegado → PASS", () => {
  for (const id of Object.keys(ISOLATED_CHECKS) as IsolatedCheckId[]) assert.equal(one(line(id), id).state, "PASS", id);
});
test("todo lo demás queda BLOCKED con motivo, nunca SKIP", () => {
  assert.deepEqual(one("", "checkout-test"), { id: "checkout-test", state: "BLOCKED", detail: "NO_ISOLATED_EVIDENCE" });
  assert.equal(one(line("checkout-test", { sourceSha: "b".repeat(40) }), "checkout-test").detail, "EVIDENCE_NOT_FOR_DEPLOYED_SHA");
  assert.equal(one(line("checkout-test", { environment: "production" }), "checkout-test").detail, "EVIDENCE_NOT_ISOLATED_PASS");
  assert.equal(one(line("checkout-test", { state: "FAIL" }), "checkout-test").detail, "EVIDENCE_NOT_ISOLATED_PASS");
  assert.equal(one(line("checkout-test", { at: "2026-11-01T00:00:00Z" }), "checkout-test").detail, "EVIDENCE_STALE_OR_FUTURE");
  assert.equal(one(line("checkout-test", { at: "2026-11-29T00:00:00Z" }), "checkout-test").detail, "EVIDENCE_STALE_OR_FUTURE");
  assert.equal(one(line("checkout-test", { facts: { ...full("checkout-test"), invalidParamsRejected: false } }), "checkout-test").detail, "EVIDENCE_INCOMPLETE");
  assert.equal(one(line("checkout-test", { facts: { ...full("checkout-test"), liveKeys: true } }), "checkout-test").detail, "EVIDENCE_INCOMPLETE");
  assert.equal(one(line("checkout-test"), "checkout-test", "unknown").detail, "DEPLOYED_SHA_UNKNOWN");
  assert.equal(one("{corrupt\n" + line("registration-confirmation"), "checkout-test").detail, "NO_ISOLATED_EVIDENCE");
  const all = accreditIsolated("", { deployedSha: SHA, now: NOW });
  assert.ok(all.every(r => r.state === "BLOCKED"));
  assert.ok(!JSON.stringify(all).includes("SKIP"));
});
test("job-recovery exige todos los hechos de la interrupción inyectada", () => {
  assert.equal(one(line("job-recovery"), "job-recovery").state, "PASS");
  assert.equal(one(line("job-recovery", { facts: { ...full("job-recovery"), staleWorkerFinishRejected: false } }), "job-recovery").detail, "EVIDENCE_INCOMPLETE");
});

test("cada control aislado queda BLOCKED si falta cualquiera de sus hechos o si un hecho no es exactamente true", () => {
  for (const id of Object.keys(ISOLATED_CHECKS) as IsolatedCheckId[]) for (const k of ISOLATED_CHECKS[id]) {
    assert.equal(one(line(id, { facts: { ...full(id), [k]: false } }), id).detail, "EVIDENCE_INCOMPLETE", `${id}.${k}=false`);
    assert.equal(one(line(id, { facts: { ...full(id), [k]: "true" } }), id).detail, "EVIDENCE_INCOMPLETE", `${id}.${k}="true"`);
  }
  assert.equal(one("", "admin-panel-390").detail, "NO_ISOLATED_EVIDENCE");
});
