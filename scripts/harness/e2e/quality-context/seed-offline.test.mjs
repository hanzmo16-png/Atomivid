/** Real seed control flow with a disconnected PG SDK double; no database connection. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
const ts=createRequire(import.meta.url)('typescript');
function execute(env){
 const calls={loads:0,connect:0,queries:0,end:0,config:null};
 class Client {
  constructor(config){calls.config=JSON.parse(JSON.stringify(config));}
  async connect(){calls.connect++;}
  async query(sql){calls.queries++;return {rows:sql.startsWith('SELECT script_json')?[{script_json:{topic:'fixture',beats:[]}}]:[]};}
  async end(){calls.end++;}
 }
 // CJS VM adaptation only: avoid shadowing the import loader with the script's createRequire binding.
 // Neither URL validation nor the Client configuration is replaced by the harness.
 const source=readFileSync('scripts/harness/e2e/quality-context/seed.ts','utf8')
  .replace('const require=createRequire(import.meta.url);','const pgRequire=createRequire("file:///synthetic/harness/seed.ts");')
  .replace('const {Client}=require(','const {Client}=pgRequire(')
  .replace('main().catch','globalThis.seedDone=main().catch');
 const modules={
  'node:module':{createRequire:()=>name=>{assert.equal(name,'fixture-pg');calls.loads++;return {Client};}},
  '../../../../src/lib/video/long-form/production-plan':{computeProductionPlan:()=>({version:3}),REAL_LONG_FORM_PROVIDER_NAMES:{}},
  '../../../../src/lib/video/long-form/test-fixtures':{documentary180sFixture:()=>({topic:'fixture',beats:[]})},
 };
 const context={exports:{},URL,process:{env},console:{log(){},error(){}},require:name=>{assert.ok(name in modules,`unexpected dependency: ${name}`);return modules[name];}};
 const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 return {calls,context,run:()=>runInNewContext(compiled,context,{timeout:1000})};
}
const env={CONTEXT_E2E_ACK:'SYNTHETIC_LOCAL_ONLY',CONTEXT_E2E_PG_URL:'postgres://postgres@127.0.0.1:55692/atomivid',HARNESS_PG_MODULE:'fixture-pg'};
test('seed rejects URL overrides, fragments, passwords, other users, ports and databases before loading PG',()=>{
 for(const uri of [env.CONTEXT_E2E_PG_URL+'?host=nonlocal.invalid',env.CONTEXT_E2E_PG_URL+'?host=/another/socket',env.CONTEXT_E2E_PG_URL+'#host=nonlocal.invalid','postgres://postgres@nonlocal.invalid:55692/atomivid','postgres://postgres@127.0.0.1:5432/atomivid','postgres://postgres@127.0.0.1:55692/production','postgres://admin@127.0.0.1:55692/atomivid','postgres://postgres:password@127.0.0.1:55692/atomivid']){
  const x=execute({...env,CONTEXT_E2E_PG_URL:uri});assert.throws(x.run,/DISPOSABLE_LOCAL_PG_REQUIRED/);assert.equal(x.calls.loads,0);assert.equal(x.calls.connect,0);assert.equal(x.calls.queries,0);
 }
});
test('seed requires the explicit synthetic ACK before even loading a PG client',()=>{
 const x=execute({...env,CONTEXT_E2E_ACK:''});assert.throws(x.run,/LOCAL_FIXTURE_ACK_REQUIRED/);assert.equal(x.calls.loads,0);
});
test('valid seed uses literal local config, never connectionString or inherited PGHOST (SDK double only)',async()=>{
 for(const host of ['127.0.0.1','localhost']){
  const x=execute({...env,CONTEXT_E2E_PG_URL:`postgres://postgres@${host}:55692/atomivid`,PGHOST:'nonlocal.invalid',PGPORT:'5432',PGDATABASE:'production'});
  x.run();await x.context.seedDone;assert.equal(x.context.process.exitCode,undefined);
  assert.deepEqual(x.calls.config,{host:'127.0.0.1',port:55692,database:'atomivid',user:'postgres'});
  assert.equal(x.calls.connect,1);assert.equal(x.calls.queries,4);assert.equal(x.calls.end,1);
 }
});
