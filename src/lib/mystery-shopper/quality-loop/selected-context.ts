/** Persisted user selection only. Never execution readiness, a wallet or permission to pay. */
import { createHash } from 'node:crypto';
import { StudioSpec } from '../../podcast/v3/spec';
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const sha=/^[a-f0-9]{64}$/;
const hash=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const textHash=(x:string)=>createHash('sha256').update(x).digest('hex');
const object=(x:unknown):Record<string,unknown>|null=>x!==null&&typeof x==='object'&&!Array.isArray(x)?x as Record<string,unknown>:null;
const finite=(x:unknown):x is number=>typeof x==='number'&&Number.isFinite(x)&&x>=0;
const fresh=(x:unknown,now:number)=>typeof x==='string'&&Number.isFinite(Date.parse(x))&&Date.parse(x)<=now&&now-Date.parse(x)<=12*3600_000;
export type Selection = {state:'RECORDED_SELECTION';source:'VIDEO_REQUEST'|'AUDIO_IMMUTABLE_AUTHORIZATION'|'STUDIO_SPEC';fingerprint:string;selectedProviders:string[]} | {state:'UNKNOWN';reason:string};
export type SelectionRows = {reels?:unknown;audio?:unknown;studio?:unknown};
function one(rows:unknown):Record<string,unknown>|null {
 if(!Array.isArray(rows)||rows.length!==1)return null;
 return object(rows[0]);
}
const absent=():Selection=>({state:'UNKNOWN',reason:'SELECTED_PLAN_UNVERIFIED'});
/** Only the image choice is persisted here. Voice, footage, music and worker selection remain unverified. */
export function reelSelection(rows:unknown,owner:string,now:number):Selection {
 const r=one(rows);if(!uuid.test(owner)||!r||!uuid.test(String(r.id))||r.user_id!==owner||r.mode!=='visual'||r.status!=='processing'||!Number.isSafeInteger(r.render_attempts)||Number(r.render_attempts)<1||!fresh(r.render_started_at,now))return absent();
 const script=object(r.script_json),segments=script?.segments;
 if(r.script_json!==undefined&&(!Array.isArray(segments)||!segments.length||segments.length>500||segments.some(s=>!object(s)||typeof s.text!=='string'||!s.text.trim())))return absent();
 if(r.reel_image_source!==null&&!['default','recraft','flux'].includes(String(r.reel_image_source)))return absent();
 return {state:'RECORDED_SELECTION',source:'VIDEO_REQUEST',fingerprint:hash([r.id,r.render_attempts,r.render_started_at,r.script_json,r.reel_image_source]),selectedProviders:['recraft','flux'].includes(String(r.reel_image_source))?[String(r.reel_image_source)]:[]};
}
/** The existing immutable facts hash binds owner, model and revision. The observer does not fetch segment manifests. ACTIVE does NOT mean running. */
export function audioSelection(rows:unknown,owner:string,now:number):Selection {
 const r=one(rows),f=object(r?.facts);if(!uuid.test(owner)||!r||!f||r.status!=='ACTIVE'||f.ownerId!==owner||!uuid.test(String(f.projectId))||r.project_key!==`audio:${owner}:${f.projectId}`||!Number.isSafeInteger(r.attempt)||Number(r.attempt)<1||!Number.isSafeInteger(f.revision)||Number(f.revision)<1||!['eleven_multilingual_v2','eleven_v4_turbo'].includes(String(f.model))||!sha.test(String(f.fingerprint))||!fresh(f.at,now)||!fresh(r.created_at,now)||!finite(f.usd)||f.usd<=0||f.usd>20)return absent();
 const facts={ownerId:f.ownerId,projectId:f.projectId,usd:f.usd,revision:f.revision,model:f.model,at:f.at,fingerprint:f.fingerprint};
 // PostgreSQL jsonb reorders object keys. Restore the exact audioContract serialization before verifying its reference.
 if(r.auth_ref!==hash(facts))return absent();
 if(r.manifest!==undefined){
 if(!Array.isArray(r.manifest)||!r.manifest.length||r.manifest.length>1000)return absent();
 const keys=new Set<string>();let units=0,total=0;
 for(const item of r.manifest){const d=object(item);if(!d||d.provider!=='elevenlabs'||d.model!==f.model||!sha.test(String(d.segment))||!Number.isSafeInteger(d.characters)||Number(d.characters)<=0||!finite(d.usd)||d.usd<=0||!/^audio_[a-f0-9]{64}$/.test(String(d.key))||d.key!==`audio_${textHash(`${r.project_key}:${r.auth_ref}:${d.segment}`)}`||keys.has(String(d.key)))return absent();keys.add(String(d.key));units+=Number(d.characters);total+=d.usd;}
 if(!Number.isSafeInteger(units)||!Number.isFinite(total)||total>f.usd+1e-9)return absent();
 }
 return {state:'RECORDED_SELECTION',source:'AUDIO_IMMUTABLE_AUTHORIZATION',fingerprint:hash([r.auth_ref,r.attempt,r.created_at,r.manifest]),selectedProviders:['elevenlabs']};
}
/** A saved StudioSpec proves selections, not the worker's environment or which providers actually ran. */
export function studioSelection(rows:unknown,owner:string,now:number):Selection {
 const r=one(rows);if(!uuid.test(owner)||!r||!uuid.test(String(r.id))||r.user_id!==owner||r.status!=='generating'||!fresh(r.authorized_at,now)||!fresh(r.run_started_at,now)||Date.parse(String(r.run_started_at))<Date.parse(String(r.authorized_at)))return absent();
 let source:string;
 if(r.spec===undefined){
  if(r.spec_version!=='podcast-studio/3'||r.spec_mode!==r.mode||!['narracion','avatar','dialogo'].includes(String(r.mode))||r.output!=='video'||!['recraft','pexels','solo_set'].includes(String(r.visual_provider))||!fresh(r.updated_at,now))return absent();
  source=String(r.visual_provider);
 }else{
  const rawSpec=object(r.spec),visual=object(rawSpec?.visual);if(!visual||!['recraft','pexels','solo_set'].includes(String(visual.provider)))return absent();
  const parsed=StudioSpec.safeParse(r.spec);if(!parsed.success||parsed.data.output!=='video'||r.mode!==parsed.data.mode)return absent();
  source=parsed.data.visual.provider;
 }
 return {state:'RECORDED_SELECTION',source:'STUDIO_SPEC',fingerprint:hash([r.id,r.authorized_at,r.run_started_at,r.spec??[r.spec_version,r.spec_mode,r.visual_provider,r.output,r.updated_at]]),selectedProviders:source==='recraft'?['recraft']:[]};
}
export function selectedContexts(rows:SelectionRows|null,owner:string,now:number){return {'reels':reelSelection(rows?.reels,owner,now),'audio-podcast':audioSelection(rows?.audio,owner,now),'video-podcast':studioSelection(rows?.studio,owner,now)};}
export function publicSelection(value:unknown):value is Extract<Selection,{state:'RECORDED_SELECTION'}>{
 const s=object(value);if(!s||s.state!=='RECORDED_SELECTION'||!sha.test(String(s.fingerprint))||!Array.isArray(s.selectedProviders))return false;
 if(s.source==='AUDIO_IMMUTABLE_AUTHORIZATION')return s.selectedProviders.length===1&&s.selectedProviders[0]==='elevenlabs';
 if(s.source==='VIDEO_REQUEST')return s.selectedProviders.length<=1&&s.selectedProviders.every(p=>['recraft','flux'].includes(p));
 return s.source==='STUDIO_SPEC'&&s.selectedProviders.length<=1&&s.selectedProviders.every(p=>p==='recraft');
}
