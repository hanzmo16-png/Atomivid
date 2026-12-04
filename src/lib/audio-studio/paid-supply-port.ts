/** Audio's synchronous TTS journal uses the existing PI ledger and whole-job envelopes.
 * Tariff costs are estimates; no provider job IDs or billing evidence are invented. */
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { LedgerStore, PaidOperation } from "../production-intelligence/ledger";
import { supabaseLedgerStore } from "../paid-calls/supabase-ledger-store";
import { submitWithSupply } from "../supply/server";
import { refreshProviderSnapshot } from "../supply/monitor";
import { AudioPaidSupplyBlockedError, insufficientCreditsMessage } from "./paid-supply-adapter";
import { isUuid, type AudioProject, type TtsModelId } from "./model";
import { assertBlobPath, type BlobStore } from "./store";
export const AUDIO_TARIFF_METHOD = "audio_studio_tts_tariff_estimate";
const hash = (v: string | Buffer) => createHash("sha256").update(v).digest("hex");
/**
 * Créditos de ElevenLabs por carácter de cada modelo, leídos de la API del proveedor (GET /v1/models,
 * `model_rates.character_cost_multiplier`, 3-dic-2026): Multilingual v2 = 1, V4 Turbo = 0.5. El saldo que lee Resource
 * Sentinel (`character_limit − character_count`) está en esos créditos, así que la reserva se mide en créditos: contar
 * cada carácter de V4 Turbo como 1 crédito duplicaba la demanda y bloqueaba episodios que sí caben.
 * Redondeo hacia arriba por intervención (nunca se subestima).
 */
export const ELEVENLABS_CREDITS_PER_CHARACTER: Record<TtsModelId, number> = { eleven_multilingual_v2: 1, eleven_v4_turbo: 0.5 };
export function audioCreditUnits(model: TtsModelId, characters: number): number {
 const rate=ELEVENLABS_CREDITS_PER_CHARACTER[model];
 if(!(rate>0)||!Number.isSafeInteger(characters)||characters<=0)throw Error("AUDIO_DEMAND_INVALID");
 return Math.ceil(characters*rate);
}
export interface AudioSegmentDemand { segment: string; characters: number; usd: number; provider: "elevenlabs"; model: string; key: string }
export interface AudioUsage { spentUsd: number; calls: number; characters: number }
export function audioContract(p: AudioProject) {
 const a=p.generation.authorization;
 if(!isUuid(p.ownerId)||!isUuid(p.id)||!a||a.revision!==p.revision||a.model!==p.ttsModel||!Number.isFinite(a.usd)||a.usd<=0||a.usd>p.budgetUsd||a.usd>20||!Number.isFinite(Date.parse(a.at))||!Number.isFinite(a.spentBefore)||a.spentBefore<0)throw Error("AUDIO_AUTHORIZATION_INVALID");
 const root=`audio:${p.ownerId}:${p.id}`;
 const facts={ownerId:p.ownerId,projectId:p.id,usd:a.usd,revision:a.revision,model:a.model,at:a.at,
  fingerprint:hash(JSON.stringify({script:p.script,voices:p.voices,voiceCount:p.voiceCount,language:p.language,model:p.ttsModel,spentBefore:a.spentBefore}))};
 const ref=hash(JSON.stringify(facts));return {root,facts,ref};
}
export function audioSegmentIdentity(p: AudioProject, segment: string) {
 const c=audioContract(p);
 if(!/^[a-f0-9]{64}$/.test(segment))throw Error("AUDIO_SEGMENT_INVALID");
 return {segment,key:`audio_${hash(`${c.root}:${c.ref}:${segment}`)}`};
}
export function audioDemand(p: AudioProject, segment: string, characters: number, usd: number): AudioSegmentDemand {
 const c=audioContract(p);
 if(!/^[a-f0-9]{64}$/.test(segment)||!Number.isSafeInteger(characters)||characters<=0||!Number.isFinite(usd)||usd<=0||usd>c.facts.usd||Math.abs(usd*10000-Math.round(usd*10000))>1e-7)throw Error("AUDIO_DEMAND_INVALID");
 return {segment,characters,usd,provider:"elevenlabs",model:p.ttsModel,key:audioSegmentIdentity(p,segment).key};
}
export interface AudioPaidSupply {
 reserve(p: AudioProject, demands: AudioSegmentDemand[]): Promise<void>;
 recover(p: AudioProject, d: Pick<AudioSegmentDemand,"key"|"segment">, bytes: Buffer): Promise<boolean>;
 synth(p: AudioProject, d: AudioSegmentDemand, blob: string, store: BlobStore, produce: () => Promise<Buffer>): Promise<Buffer>;
 usage(p: AudioProject): Promise<AudioUsage | null>;
}
type Rpc = (name: string,args: Record<string,unknown>) => Promise<{data: unknown;error: unknown}>;
<<<<<<< HEAD
export function audioPaidSupply(deps: { ledger: LedgerStore; rpc: Rpc; now?: () => string; beforeReserve?: () => Promise<void>; explainRefusal?: (units: number) => Promise<string | null> }): AudioPaidSupply {
=======
export function audioPaidSupply(deps: { ledger: LedgerStore; rpc: Rpc; now?: () => string; beforeReserve?: () => Promise<void>; explainRefusal?: (units: number) => Promise<boolean | null> }): AudioPaidSupply {
>>>>>>> origin/claude/atomivid-mvp-setup-0079jv
 const {ledger,rpc}=deps, now=deps.now??(()=>new Date().toISOString());
 async function settle(p: AudioProject,d: Pick<AudioSegmentDemand,"key"|"segment">,bytes: Buffer) {
  const row=await ledger.get(d.key);if(!row)return false;
  if(row.projectId!==audioContract(p).root||row.shotId!==d.segment||row.provider!=="elevenlabs"||row.model!==p.ttsModel||row.method!==AUDIO_TARIFF_METHOD)throw Error("AUDIO_JOURNAL_MISMATCH");
  let receipt: {sha256?:string;costBasis?:string};try{receipt=JSON.parse(row.resultRef??"");}catch{throw Error("AUDIO_RECONCILIATION_REQUIRED");}
  if(receipt.sha256!==hash(bytes)||receipt.costBasis!=="ESTIMATED_TARIFF")throw Error("AUDIO_CACHE_RESTORATION_REQUIRED");
  if(row.status==="COMMITTED")return true;
  if(row.status!=="PROVIDER_JOB_RECORDED"||!await ledger.update(d.key,"PROVIDER_JOB_RECORDED",{status:"COMMITTED",updatedAt:now()}))throw Error("AUDIO_RECONCILIATION_REQUIRED");
  return true;
 }
 return {
  async reserve(p,demands) {
   const c=audioContract(p), unique=new Map(demands.map(d=>[d.segment,d]));
   if(unique.size!==demands.length||demands.some(d=>JSON.stringify(d)!==JSON.stringify(audioDemand(p,d.segment,d.characters,d.usd)))||demands.reduce((n,d)=>n+Math.round(d.usd*10000),0)>Math.round(c.facts.usd*10000))throw Error("AUDIO_MANIFEST_INVALID");
   await deps.beforeReserve?.();
   const result=await rpc("pi_reserve_audio_supply",{p_ref:c.ref,p_facts:c.facts,p_manifest:demands,p_legacy:{spentUsd:p.spentUsd,calls:p.generation.providerCalls,characters:p.generation.charsSynthesized}});
   if(result.error||(result.data as {reserved?:unknown})?.reserved!==true) {
<<<<<<< HEAD
    const units=demands.reduce((n,d)=>n+d.characters,0);
    throw new AudioPaidSupplyBlockedError(await deps.explainRefusal?.(units).catch(()=>null) ?? undefined);
=======
    // Solo el rechazo de suministro se explica; conciliación, caché o autorización cambiada conservan el mensaje genérico.
    const supply=!result.error&&(result.data as {reason?:unknown})?.reason==="audio supply unavailable";
    const units=demands.reduce((n,d)=>n+d.characters,0);
    const why=supply?await deps.explainRefusal?.(units).catch(()=>null):null;
    throw new AudioPaidSupplyBlockedError(why?insufficientCreditsMessage(p.ttsModel==="eleven_multilingual_v2"):undefined);
>>>>>>> origin/claude/atomivid-mvp-setup-0079jv
   }
  },
  recover: settle,
  async synth(p,d,blob,store,produce) {
   if(!ledger.submit)throw Error("AUDIO_ATOMIC_SUBMIT_REQUIRED");
   const c=audioContract(p);
   assertBlobPath(blob,p.ownerId,p.id);
   if(!blob.endsWith(`/tts/${d.segment}.mp3`))throw Error("AUDIO_CACHE_PATH_INVALID");
   if(JSON.stringify(d)!==JSON.stringify(audioDemand(p,d.segment,d.characters,d.usd)))throw Error("AUDIO_DEMAND_INVALID");
   const op: PaidOperation={idempotencyKey:d.key,projectId:c.root,shotId:d.segment,provider:d.provider,model:d.model,method:AUDIO_TARIFF_METHOD,attemptKind:"initial",reservedUsd:d.usd,capacityUnits:d.characters,committedUsd:null,status:"RESERVED",providerJobId:null,resultRef:null,updatedAt:now()};
   let row=await ledger.get(d.key);
   if(!row){await ledger.insert(op);row=await ledger.get(d.key);}
   if(!row)throw Error("AUDIO_LEDGER_UNAVAILABLE");
   if(row.projectId!==op.projectId||row.shotId!==op.shotId||row.provider!==op.provider||row.model!==op.model||row.method!==op.method||row.reservedUsd!==op.reservedUsd||row.capacityUnits!==op.capacityUnits)throw Error("AUDIO_JOURNAL_MISMATCH");
   if(row.status==="COMMITTED"||row.status==="PROVIDER_JOB_RECORDED") {
    const bytes=await store.getBlob(blob);if(!bytes)throw Error("AUDIO_CACHE_RESTORATION_REQUIRED");await settle(p,d,bytes);return bytes;
   }
   if(row.status!=="RESERVED"||!await ledger.submit(row,now()))throw Error("AUDIO_RECONCILIATION_REQUIRED");
   // No retry/refund after an uncertain send. A crash leaves SUBMITTED durably fenced.
   const bytes=await produce();
   if(bytes.length===0)throw Error("AUDIO_EMPTY_RESULT");
   await store.putBlob(blob,bytes,"audio/mpeg");
   const durable=await store.getBlob(blob);
   if(!durable||hash(durable)!==hash(bytes))throw Error("AUDIO_CACHE_RESTORATION_REQUIRED");
   const resultRef=JSON.stringify({path:blob,sha256:hash(bytes),costBasis:"ESTIMATED_TARIFF"});
   if(!await ledger.update(d.key,"SUBMITTED",{status:"PROVIDER_JOB_RECORDED",committedUsd:d.usd,resultRef,updatedAt:now()}))throw Error("AUDIO_RECONCILIATION_REQUIRED");
   await settle(p,d,bytes);return bytes;
  },
  async usage(p) {
   const r=await rpc("pi_audio_supply_usage",{p_root:audioContract(p).root});
   if(r.error)throw Error("AUDIO_USAGE_UNAVAILABLE");if(r.data===null)return null;
   const d=r.data as Record<string,unknown>,spentUsd=Number(d.spentUsd),calls=Number(d.calls),characters=Number(d.characters);
   if(d.spentUsd==null||d.calls==null||d.characters==null||!Number.isFinite(spentUsd)||spentUsd<0||!Number.isSafeInteger(calls)||calls<0||!Number.isSafeInteger(characters)||characters<0)throw Error("AUDIO_USAGE_UNAVAILABLE");
   return {spentUsd,calls,characters};
  },
 };
}
/** Reservation precedes per-segment submission; refresh only a provably stale balance before the atomic reserve. */
export async function refreshAudioReservationSupply(service: SupabaseClient, refresh=refreshProviderSnapshot):Promise<void> {
 const {data,error}=await service.rpc("pi_supply_state",{p_provider:"elevenlabs"});
 if(!error&&data?.level==="UNKNOWN"&&data?.reason==="balance unverified or stale") {
  await refresh(service,"elevenlabs").catch(()=>false);
 }
 // The reservation RPC still owns admission, cash caps, concurrency and reconciliation.
}
<<<<<<< HEAD
/** Tras un rechazo: si la última lectura verificada del proveedor no cubre la demanda, devuelve el motivo exacto. */
export async function explainAudioRefusal(service: SupabaseClient, units: number): Promise<string | null> {
 const {data,error}=await service.from("pi_capacity_snapshots").select("available,renewal_date,reliability,checked_at")
  .eq("provider","elevenlabs").eq("unit","character").order("checked_at",{ascending:false}).limit(1);
 const s=(data as {available:number|null;renewal_date:string|null;reliability:string}[]|null)?.[0];
 if(error||!s||s.reliability!=="provider_api"||s.available===null||!Number.isFinite(Number(s.available)))return null;
 const available=Number(s.available);
 return available<units?insufficientCreditsMessage(units,available,s.renewal_date):null;
=======
/** Tras un rechazo de suministro: true solo si una lectura RECIENTE y verificada del proveedor no cubre la demanda. */
export const AUDIO_REFUSAL_READING_MAX_AGE_MS = 5 * 60_000;
export async function explainAudioRefusal(service: SupabaseClient, units: number, now: () => number = Date.now): Promise<boolean | null> {
 const {data,error}=await service.from("pi_capacity_snapshots").select("available,reliability,checked_at")
  .eq("provider","elevenlabs").eq("unit","character").order("checked_at",{ascending:false}).limit(1);
 const s=(data as {available:number|null;reliability:string;checked_at:string}[]|null)?.[0];
 if(error||!s||s.reliability!=="provider_api"||s.available===null||!Number.isFinite(Number(s.available)))return null;
 const age=now()-Date.parse(s.checked_at);
 if(!Number.isFinite(age)||age<0||age>AUDIO_REFUSAL_READING_MAX_AGE_MS)return null;
 return Number(s.available)<units?true:null;
>>>>>>> origin/claude/atomivid-mvp-setup-0079jv
}
export function supabaseAudioPaidSupply(service: SupabaseClient): AudioPaidSupply {
 const ledger=supabaseLedgerStore(service);
 // Mandatory even in local real mode: NODE_ENV and optional guard flags never bypass atomic admission.
 ledger.submit=op=>submitWithSupply(service,op);
 return audioPaidSupply({ledger,rpc:async(name,args)=>service.rpc(name,args),beforeReserve:()=>refreshAudioReservationSupply(service),explainRefusal:units=>explainAudioRefusal(service,units)});
}
