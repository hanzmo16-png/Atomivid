import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

test("proposed App bypass cannot bypass history/deletion controls", () => {
  const text = readFileSync(new URL("../../docs/final-integration/corrector-remediation-381/rulesets.proposed.json.txt", import.meta.url), "utf8");
  const policies = JSON.parse(text.split("\n").filter(l => !l.trim().startsWith("//")).join("\n"));
  assert.ok(policies.every((p: {enforcement: string}) => p.enforcement === "disabled"));
  const history = policies.find((p: {name: string}) => p.name === "R2-history-no-bypass");
  assert.deepEqual(history.bypass_actors, []);
  assert.deepEqual(history.rules.map((r: {type: string}) => r.type).sort(), ["deletion", "non_fast_forward"]);
  assert.deepEqual(history.conditions.ref_name.include, ["refs/heads/corrector/**"]);
  const app = policies.find((p: {name: string}) => p.name === "R2-corrector-branches");
  assert.deepEqual(app.rules.map((r: {type: string}) => r.type).sort(), ["creation", "update"]);
});
