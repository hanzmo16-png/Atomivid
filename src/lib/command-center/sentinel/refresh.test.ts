import test from "node:test";
import assert from "node:assert/strict";
import { createViewRefresher, STALE_AFTER_MS } from "@/app/dashboard/command-center/sentinel/SentinelFreshness";
const START = Date.parse("2026-12-04T14:00:00Z");
function setup(generatedAt = new Date(START).toISOString()) {
 let now=START,visible=true,calls=0;
 const tick=createViewRefresher({generatedAt,now:()=>now,visible:()=>visible,refresh:()=>{calls++;}});
 return {tick,advance:(ms:number)=>{now+=ms;},show:(v:boolean)=>{visible=v;},calls:()=>calls};
}
test("open Sentinel view re-reads updated server records at five minutes, not only its age label",()=>{
 const s=setup();s.tick();s.advance(STALE_AFTER_MS-1);s.tick();assert.equal(s.calls(),0);
 s.advance(1);s.tick();assert.equal(s.calls(),1);
});
test("no refresh flood while a previous route result is delayed or failed",()=>{
 const s=setup();s.advance(STALE_AFTER_MS);s.tick();
 for(let i=0;i<9;i++){s.advance(30_000);s.tick();}assert.equal(s.calls(),1);
 s.advance(30_000);s.tick();assert.equal(s.calls(),2);
});
test("hidden tabs do not poll and re-read when visible again",()=>{
 const s=setup();s.show(false);s.advance(2*STALE_AFTER_MS);s.tick();assert.equal(s.calls(),0);
 s.show(true);s.tick();assert.equal(s.calls(),1);
});
test("invalid age triggers a bounded re-read, future clock does not freeze refresh",()=>{
 const invalid=setup("invalid");invalid.tick();invalid.tick();assert.equal(invalid.calls(),1);
 const future=setup(new Date(START+86400_000).toISOString());future.tick();assert.equal(future.calls(),0);
 future.advance(STALE_AFTER_MS);future.tick();assert.equal(future.calls(),1);
});
