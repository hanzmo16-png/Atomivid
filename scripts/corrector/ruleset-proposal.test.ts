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
  assert.deepEqual(history.conditions.ref_name.include, ["refs/heads/codex/aql-approved-policy-fix", "refs/heads/automation/quality-loop-state"]);
  const app = policies.find((p: {name: string}) => p.name === "R2-corrector-branches");
  assert.deepEqual(app.rules.map((r: {type: string}) => r.type).sort(), ["creation", "update"]);
});

test("hypothetical activation preserves AQL CAS but grants no corrector escape route", () => {
  const text=readFileSync(new URL("../../docs/final-integration/corrector-remediation-381/rulesets.proposed.json.txt",import.meta.url),"utf8");
  type Rule = {conditions:{ref_name:{include:string[];exclude:string[]}};rules:{type:string}[];bypass_actors:{actor_type:string;actor_id:string|number;bypass_mode:string}[]};
  const policies:Rule[]=JSON.parse(text.split("\n").filter(l=>!l.trim().startsWith("//")).join("\n"));
  const matches=(pattern:string,ref:string)=>pattern==="~ALL"||pattern===ref||(pattern==="~DEFAULT_BRANCH"&&ref==="refs/heads/claude/atomivid-mvp-setup-0079jv");
  const permitted=(ref:string,operation:string,app:string|number)=>policies.every(p=>{
    if(!p.conditions.ref_name.include.some(x=>matches(x,ref))||p.conditions.ref_name.exclude.some(x=>matches(x,ref)))return true;
    if(!p.rules.some(r=>r.type===operation))return true;
    return p.bypass_actors.some(a=>a.actor_type==="Integration"&&a.actor_id===app&&a.bypass_mode==="always");
  });
  for(const op of ["creation","update"]) {
    assert.equal(permitted("refs/heads/automation/quality-loop-state",op,15368),true,`AQL ${op}`);
    assert.equal(permitted("refs/heads/automation/quality-loop-state",op,"<APP_ID>"),false,`corrector state ${op}`);
    assert.equal(permitted("refs/heads/automation/other-state",op,"<APP_ID>"),false,`other automation ${op}`);
  }
  for(const op of ["creation","update"])assert.equal(permitted("refs/heads/codex/aql-approved-policy-fix",op,"<APP_ID>"),true);
  for(const op of ["non_fast_forward","deletion"]) {
    assert.equal(permitted("refs/heads/codex/aql-approved-policy-fix",op,"<APP_ID>"),false);
    assert.equal(permitted("refs/heads/automation/quality-loop-state",op,15368),false);
  }
  assert.equal(permitted("refs/heads/corrector/unapproved","creation","<APP_ID>"),false);
  assert.equal(permitted("refs/heads/claude/atomivid-mvp-setup-0079jv","update","<APP_ID>"),false);
});

test("disabled workflow example passes base/defect inputs and never executes PR head", () => {
  const text=readFileSync(new URL("../../docs/final-integration/corrector-remediation-381/corrector-scope.yml.txt",import.meta.url),"utf8");
  for(const binding of ["BASE_REF:","BASE_SHA:","HEAD_REF:","HEAD_SHA:","DEFECT_ID="])assert.ok(text.includes(binding),binding);
  assert.ok(text.includes("ref: ${{ github.event.pull_request.base.sha }}"));
  assert.ok(text.includes('"$DEFAULT_REF" == "$BASE_REF"'));
  assert.ok(text.includes("codex/aql-approved-policy-fix"));
  assert.ok(text.includes("persist-credentials: false"));
  assert.ok(text.includes("contents: read"));
  assert.ok(text.includes("npm ci --ignore-scripts"));
  assert.ok(!text.includes("secrets."));
  assert.ok(!text.includes("checkout@v4\n        with:\n          ref: ${{ github.event.pull_request.head.sha }}"));
});
