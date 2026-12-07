import test from "node:test";
import assert from "node:assert/strict";
import { readOnlyProviderHealth } from "./monitor";
const env={ELEVENLABS_API_KEY:"private-eleven",RUNWAY_API_KEY:"private-runway",HEYGEN_API_KEY:"private-heygen",FAL_ADMIN_KEY:"private-fal"};
test("read-only health uses four official GETs once, never a DB credential, and exports no amounts or identity",async()=>{
 const calls:string[]=[];
 const request=(async(u,init)=>{
  const url=String(u);calls.push(url);assert.equal(init?.method??"GET","GET");
  if(url.includes("elevenlabs"))return Response.json({character_limit:800000,character_count:1000});
  if(url.includes("runwayml"))return Response.json({creditBalance:321});
  if(url.includes("heygen"))return Response.json({data:{email:"private@example.test",billing_type:"wallet",wallet:{currency:"usd",remaining_balance:123.45}}});
  if(url.includes("api.fal.ai"))return Response.json({credits:{currency:"USD",current_balance:987.65}});
  throw Error("UNEXPECTED_REQUEST");
 }) as typeof fetch;
 const guarded=new Proxy(env,{get(t,k){if(String(k).includes("SUPABASE"))throw Error("DATABASE_ACCESS_FORBIDDEN");return t[k as keyof typeof t];}});
 const result=await readOnlyProviderHealth(guarded,request,"2026-12-07T16:00:00Z");
 assert.equal(calls.length,4);assert.equal(new Set(calls).size,4);
 assert.ok(result.providers.every(p=>p.balanceVerified&&p.positiveObservedBalance));
 assert.doesNotMatch(JSON.stringify(result),/123\.45|987\.65|800000|private|example/);
});
test("missing bindings make no requests and remain unverified",async()=>{
 const r=await readOnlyProviderHealth({},(async()=>{throw Error("NETWORK_FORBIDDEN");}) as typeof fetch);
 assert.ok(r.providers.every(p=>!p.balanceVerified&&p.positiveObservedBalance===null));
});
test("failed or malformed billing API never becomes funded capacity",async()=>{
 const r=await readOnlyProviderHealth(env,(async()=>Response.json({error:"not a balance"},{status:503})) as typeof fetch);
 assert.ok(r.providers.every(p=>!p.balanceVerified&&p.positiveObservedBalance===null));
});
