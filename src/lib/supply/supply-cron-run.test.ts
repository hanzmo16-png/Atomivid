import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import path from "node:path";

test("loading an observation-only cron never loads queue resume or the render worker graph",()=>{
 const entry=pathToFileURL(path.resolve("src/lib/supply/supply-cron-run.ts")).href;
 const code=`import { registerHooks } from "node:module";
 registerHooks({resolve(specifier,context,next){
  if(specifier==="@/lib/worker"||specifier==="@/lib/supply/queue")throw Error("PAID_WORKER_GRAPH_LOADED_BEFORE_ADMISSION");
  return next(specifier,context);
 }});
 await import(${JSON.stringify(entry)});`;
 const r=spawnSync(process.execPath,["--import","tsx","--input-type=module","-e",code],
  {encoding:"utf8",timeout:30_000,env:{PATH:process.env.PATH,NODE_ENV:"test"}});
 assert.equal(r.status,0,r.stderr||r.error?.message);
});
