import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { audioContract, audioCreditUnits, explainAudioRefusal, audioDemand, audioSegmentIdentity, audioPaidSupply, refreshAudioReservationSupply } from "./paid-supply-port";
import { memoryLedgerStore } from "../production-intelligence/ledger";
import { memoryStore, projectDir } from "./store";
import { newProject, applyInput, scriptLines } from "./model";
import type { StudioVoice } from "./voice";
import { renderProject } from "./render";
const ownerId="11111111-1111-4111-8111-111111111111",id="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
function setup() {
 let p=applyInput(newProject({ownerId,id,now:"2026-11-27T00:00:00Z",voiceCount:1}),{script:"Voz de prueba offline.",music:{mode:"sin_musica",mood:"calma",volume:0,ducking:false,intro:false,outro:false}},"2026-11-27T00:00:00Z");
 p={...p,generation:{...p.generation,status:"en_cola",kind:"generar",authorization:{revision:p.revision,model:p.ttsModel,at:"2026-11-27T00:00:00Z",usd:1,spentBefore:0}}};
 const ledger=memoryLedgerStore();ledger.submit=async(op,at)=>ledger.update(op.idempotencyKey,"RESERVED",{status:"SUBMITTED",updatedAt:at});
 const rpc=async(name:string)=>({error:null,data:name==="pi_reserve_audio_supply"?{reserved:true}:{spentUsd:[...ledger.ops.values()].filter(o=>o.status==="COMMITTED").reduce((n,o)=>n+o.committedUsd!,0),calls:[...ledger.ops.values()].filter(o=>o.status==="COMMITTED").length,characters:[...ledger.ops.values()].filter(o=>o.status==="COMMITTED").reduce((n,o)=>n+o.capacityUnits!,0)}});
 const port=audioPaidSupply({ledger,rpc}),store=memoryStore();
 const d=audioDemand(p,createHash("sha256").update("segment").digest("hex"),20,.01),blob=`${projectDir(ownerId,id)}/tts/${d.segment}.mp3`;
 return {p,ledger,port,store,d,blob,rpc};
}
test("authorization and manifest reject nonfinite/zero costs, duplicate segments, excess cap and missing atomic submit",async()=>{
 const {p,port,d,store,blob}=setup();
 for(const usd of [0,-1,NaN,Infinity,2,.00001])assert.throws(()=>audioDemand(p,d.segment,20,usd));
 assert.throws(()=>audioContract({...p,generation:{...p.generation,authorization:{...p.generation.authorization!,usd:NaN}}}));
 await assert.rejects(port.reserve(p,[d,d]),/MANIFEST/);
 const ledger=memoryLedgerStore(),unsafe=audioPaidSupply({ledger,rpc:async()=>({error:null,data:{reserved:true}})});
 let sends=0;await assert.rejects(unsafe.synth(p,d,blob,store,async()=>{sends++;return Buffer.from("speech");}),/ATOMIC_SUBMIT/);assert.equal(sends,0);
});
test("two concurrent callers produce one durable send and no synthetic provider ID; retry reuses verified cache",async()=>{
 const {p,port,d,store,blob,ledger}=setup();await port.reserve(p,[d]);let sends=0;
 const produce=async()=>{sends++;return Buffer.from("existing binary speech");};
 const results=await Promise.allSettled([port.synth(p,d,blob,store,produce),port.synth(p,d,blob,store,produce)]);
 assert.ok(results.some(r=>r.status==="fulfilled"));assert.equal(sends,1);
 assert.equal(ledger.ops.get(d.key)!.status,"COMMITTED");assert.equal(ledger.ops.get(d.key)!.providerJobId,null);
 assert.match(ledger.ops.get(d.key)!.resultRef!,/ESTIMATED_TARIFF/);
 await port.synth(p,d,blob,store,produce);assert.equal(sends,1);
 assert.deepEqual(await port.usage(p),{spentUsd:.01,calls:1,characters:20});
});
test("timeout or lost provider response stays SUBMITTED; repeated attempts never resend",async()=>{
 const {p,port,d,store,blob,ledger}=setup();let sends=0;
 for(let i=0;i<3;i++)await assert.rejects(port.synth(p,d,blob,store,async()=>{sends++;throw Error("LOST_RESPONSE");}));
 assert.equal(sends,1);assert.equal(ledger.ops.get(d.key)!.status,"SUBMITTED");
});
test("crash after durable receipt resumes settlement once; lost/tampered committed cache requires restore",async()=>{
 const {p,port,d,store,blob,ledger}=setup();let sends=0;const update=ledger.update.bind(ledger);let fail=true;
 ledger.update=async(k,s,patch)=>{if(patch.status==="COMMITTED"&&fail){fail=false;throw Error("CRASH_BEFORE_COMMIT");}return update(k,s,patch);};
 const produce=async()=>{sends++;return Buffer.from("speech");};await assert.rejects(port.synth(p,d,blob,store,produce));
 assert.equal(ledger.ops.get(d.key)!.status,"PROVIDER_JOB_RECORDED");await port.synth(p,d,blob,store,produce);assert.equal(sends,1);
 store.blobs.set(blob,Buffer.from("corruption"));await assert.rejects(port.synth(p,d,blob,store,produce),/RESTORATION/);assert.equal(sends,1);
 store.getBlob=async()=>null;await assert.rejects(port.synth(p,d,blob,store,produce),/RESTORATION/);assert.equal(sends,1);
});
test("cache write failure or journal receipt failure never repeats an uncertain provider call",async()=>{
 for(const boundary of ["cache","receipt"]){const {p,port,d,store,blob,ledger}=setup();let sends=0;
  if(boundary==="cache")store.putBlob=async()=>{throw Error("DISK_ERROR");};
  else {const update=ledger.update.bind(ledger);ledger.update=async(k,s,patch)=>patch.status==="PROVIDER_JOB_RECORDED"?false:update(k,s,patch);}
  const produce=async()=>{sends++;return Buffer.from("speech");};
  await assert.rejects(port.synth(p,d,blob,store,produce));await assert.rejects(port.synth(p,d,blob,store,produce));
  assert.equal(sends,1);assert.equal(ledger.ops.get(d.key)!.status,"SUBMITTED");
 }
});
test("real-mode Audio adapter renders fresh playable MP3 through financial port using local WAV only, then reuses cache",async()=>{
 const {p,port,store,ledger}=setup();await store.create(p);let sends=0;
 const voice: StudioVoice={mode:"elevenlabs" as const,voiceIdFor:()=>"offline-voice",provider:(model)=>({name:"elevenlabs",model,label:"real adapter (untested live)",usdFor:()=>.01,async synth(_text:string,_voice:string,dest:string){sends++;execFileSync("ffmpeg",["-y","-v","error","-f","lavfi","-i","sine=frequency=440:duration=3","-ar","48000","-ac","1",dest]);return {actualUsd:.01};}})};
 assert.equal(await renderProject({store,voice,paidSupply:port,musicDir:"/tmp/audio-studio-test-music"},ownerId,id),"terminada");
 const result=(await store.get(ownerId,id))!;assert.equal(result.spentUsd,.01);assert.equal(result.generation.providerCalls,1);assert.equal(sends,1);
 assert.ok((await store.getBlob(result.audio!.path))!.length>1000);assert.equal(ledger.ops.size,1);
 await store.put({...result,spentUsd:0,generation:{...result.generation,status:"en_cola",providerCalls:0,charsSynthesized:0}});
 assert.equal(await renderProject({store,voice,paidSupply:port,musicDir:"/tmp/audio-studio-test-music"},ownerId,id),"terminada");
 const recovered=(await store.get(ownerId,id))!;assert.equal(sends,1);assert.equal(recovered.spentUsd,.01);assert.equal(recovered.generation.providerCalls,1);assert.equal(recovered.generation.charsSynthesized,audioCreditUnits(p.ttsModel,scriptLines(p.script,1)[0].text.length));
});

test("stored voice settlement never needs the current tariff or a newly invented cost",async()=>{
 const {p,port,d,store,blob}=setup();const bytes=Buffer.from("stored speech");
 await port.synth(p,d,blob,store,async()=>bytes);
 assert.equal(await port.recover(p,audioSegmentIdentity(p,d.segment),bytes),true);
});

test("stale Audio reservation refreshes once before atomic admission, never after an uncertain send",async()=>{
 const {p,d,ledger}=setup();const order:string[]=[];
 const port=audioPaidSupply({ledger,beforeReserve:async()=>{order.push("refresh");},rpc:async()=>{order.push("reserve");return {error:null,data:{reserved:true}};}});
 await port.reserve(p,[d]);assert.deepEqual(order,["refresh","reserve"]);
 await assert.rejects(port.reserve(p,[d,d]),/MANIFEST/);assert.equal(order.length,2);
});
test("only stale balance triggers GET refresh; exhausted, disabled, unknown and RPC errors stay fail closed",async()=>{
 for(const [level,reason,error,expected] of [["UNKNOWN","balance unverified or stale",null,1],["RED","exhausted",null,0],["UNKNOWN","disabled",null,0],["UNKNOWN","balance unverified or stale",{},0],["GREEN","ok",null,0]] as const){
  let calls=0;const service={rpc:async()=>({data:{level,reason},error})};
  await refreshAudioReservationSupply(service as never,async()=>{calls++;throw Error("provider unavailable");});assert.equal(calls,expected);
 }
});
test("refused whole-job reservation reports no new send, preserving uncertain-send guards",async()=>{
 const {p,d,ledger}=setup();const port=audioPaidSupply({ledger,rpc:async()=>({error:null,data:{reserved:false}})});
 await assert.rejects(port.reserve(p,[d]),/reserva de recursos verificada/);assert.equal(ledger.ops.size,0);
});
test("créditos por modelo: Multilingual v2 = 1 por carácter, V4 Turbo = 0.5 (redondeo hacia arriba, nunca subestima)",()=>{
 assert.equal(audioCreditUnits("eleven_multilingual_v2",14855),14855);
 assert.equal(audioCreditUnits("eleven_v4_turbo",14855),7428);
 assert.equal(audioCreditUnits("eleven_v4_turbo",1),1);
 assert.throws(()=>audioCreditUnits("eleven_v4_turbo",0),/AUDIO_DEMAND_INVALID/);
});
<<<<<<< HEAD
test("rechazo por créditos insuficientes: mensaje exacto (necesita, quedan, renovación), sin envío ni cargo",async()=>{
 const {p,d,ledger}=setup();
 const port=audioPaidSupply({ledger,rpc:async()=>({error:null,data:{reserved:false,reason:"audio supply unavailable"}}),explainRefusal:async units=>{assert.equal(units,d.characters);return (await import("./paid-supply-adapter")).insufficientCreditsMessage(14855,11934,"2026-12-09");}});
 await assert.rejects(port.reserve(p,[d]),(e:Error)=>e.name==="AudioPaidSupplyBlockedError"&&/necesita 14,855 y quedan 11,934 \(se renuevan el 9 de diciembre\)/.test(e.message)&&/ningún cargo/.test(e.message)&&/Reanudar/.test(e.message));
 assert.equal(ledger.ops.size,0);
 // Sin explicación verificable (lectura ausente o la demanda cabe): mensaje genérico, igual de cerrado.
 const generic=audioPaidSupply({ledger,rpc:async()=>({error:null,data:{reserved:false}}),explainRefusal:async()=>null});
 await assert.rejects(generic.reserve(p,[d]),/reserva de recursos verificada/);
 const failing=audioPaidSupply({ledger,rpc:async()=>({error:null,data:{reserved:false}}),explainRefusal:async()=>{throw Error("db");}});
 await assert.rejects(failing.reserve(p,[d]),/reserva de recursos verificada/);
});
test("explainAudioRefusal: solo con lectura verificada del proveedor y solo si no cubre la demanda",async()=>{
 const svc=(row:unknown,error:unknown=null)=>({from:()=>{const q={select:()=>q,eq:()=>q,order:()=>q,limit:async()=>({data:row?[row]:[],error})};return q;}}) as never;
 assert.match((await explainAudioRefusal(svc({available:11934,renewal_date:"2026-12-09",reliability:"provider_api",checked_at:"x"}),14855))!,/necesita 14,855 y quedan 11,934/);
 assert.equal(await explainAudioRefusal(svc({available:20000,renewal_date:null,reliability:"provider_api",checked_at:"x"}),14855),null);
 assert.equal(await explainAudioRefusal(svc({available:null,renewal_date:null,reliability:"none",checked_at:"x"}),14855),null);
 assert.equal(await explainAudioRefusal(svc(null,{message:"x"}),14855),null);
=======
test("rechazo por créditos insuficientes: mensaje claro sin revelar saldo de la cuenta, sin envío ni cargo; solo para rechazo de suministro",async()=>{
 const {p,d,ledger}=setup();
 const refuse=(data:unknown,error:unknown=null)=>audioPaidSupply({ledger,rpc:async()=>({error,data}),explainRefusal:async units=>{assert.equal(units,d.characters);return true;}});
 await assert.rejects(refuse({reserved:false,reason:"audio supply unavailable"}).reserve(p,[d]),(e:Error)=>e.name==="AudioPaidSupplyBlockedError"&&/créditos de voz disponibles en este momento no alcanzan/.test(e.message)&&/ningún cargo/.test(e.message)&&/Reanudar/.test(e.message)&&!/\d{3}/.test(e.message));
 assert.equal(ledger.ops.size,0);
 // Otros motivos (o error de la llamada) nunca se presentan como falta de créditos.
 for(const [data,error] of [[{reserved:false,reason:"audio reconciliation required"},null],[{reserved:false,reason:"audio authorization changed"},null],[null,{message:"rpc"}]] as const)
  await assert.rejects(refuse(data,error).reserve(p,[d]),/reserva de recursos verificada/);
 const unexplained=audioPaidSupply({ledger,rpc:async()=>({error:null,data:{reserved:false,reason:"audio supply unavailable"}}),explainRefusal:async()=>null});
 await assert.rejects(unexplained.reserve(p,[d]),/reserva de recursos verificada/);
 const failing=audioPaidSupply({ledger,rpc:async()=>({error:null,data:{reserved:false,reason:"audio supply unavailable"}}),explainRefusal:async()=>{throw Error("db");}});
 await assert.rejects(failing.reserve(p,[d]),/reserva de recursos verificada/);
});
test("V4 Turbo no se sugiere cuando el episodio ya lo usa",async()=>{
 const {insufficientCreditsMessage}=await import("./paid-supply-adapter");
 assert.match(insufficientCreditsMessage(true),/V4 Turbo/);assert.doesNotMatch(insufficientCreditsMessage(false),/V4 Turbo/);
});
test("explainAudioRefusal: solo con lectura verificada y reciente del proveedor, y solo si no cubre la demanda",async()=>{
 const NOW=Date.parse("2026-12-03T23:30:00Z"),fresh="2026-12-03T23:28:00Z",old="2026-12-03T23:20:00Z";
 const svc=(row:unknown,error:unknown=null)=>({from:()=>{const q={select:()=>q,eq:()=>q,order:()=>q,limit:async()=>({data:row?[row]:[],error})};return q;}}) as never;
 const r=(available:number|null,checked_at:string,reliability="provider_api")=>svc({available,reliability,checked_at});
 assert.equal(await explainAudioRefusal(r(11934,fresh),14855,()=>NOW),true);
 assert.equal(await explainAudioRefusal(r(20000,fresh),14855,()=>NOW),null);
 assert.equal(await explainAudioRefusal(r(11934,old),14855,()=>NOW),null);
 assert.equal(await explainAudioRefusal(r(null,fresh,"none"),14855,()=>NOW),null);
 assert.equal(await explainAudioRefusal(svc(null,{message:"x"}),14855,()=>NOW),null);
>>>>>>> origin/claude/atomivid-mvp-setup-0079jv
});
