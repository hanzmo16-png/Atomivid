/** QA-only projection of a persisted attempt. Observation NEVER reserves or admits work. */
import { selectedContexts, publicSelection, type SelectionRows } from './selected-context';
import { createHash } from 'node:crypto';
import { isBetaQaUser } from '../../video/long-form/private-access';
import { resolveExecutablePlan, type ProductionPlanBeatInput } from '../../video/long-form/production-plan';
import { getFeatureFlags } from '../../video/feature-flags';
import { jobSupplyDemands } from '../../supply/job';
import { PRODUCTS } from './model';
import { PRODUCT_PROVIDER_IMPACT, recordedProviderFootprint, providerReadiness, sentinelStatus } from './policy';

type Product = typeof PRODUCTS[number];
type User = { id: string; email_confirmed_at?: string };
export type ContextRow = { id: string; user_id: string; mode: string; status: string; render_attempts: number;
 render_started_at: string | null; long_form_confirmed_at: string | null; long_form_production_plan: unknown; script_json: unknown };
const UUID=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const SHA=/^[a-f0-9]{40}$/;
const unknown=(reason:string)=>({state:'UNKNOWN' as const,reason});
export function recordedAttemptContext(product:Product,rows:unknown,userId:string,now:number) {
 if(product==='audio-podcast')return unknown('AUDIO_ATTEMPT_PROVIDER_SNAPSHOT_NOT_PERSISTED');
 if(product==='video-podcast')return unknown('STUDIO_SPEC_IS_NOT_AN_EXECUTION_PROVIDER_SNAPSHOT');
 if(!Array.isArray(rows)||rows.length>=4)return unknown('ATTEMPT_QUERY_UNVERIFIED');
 const mode=product==='youtube'?'long_form':'visual';
 const selected=rows.filter(r=>r?.mode===mode&&r?.status==='processing');
 if(selected.length!==1)return unknown(selected.length?'MULTIPLE_ACTIVE_ATTEMPTS':'NO_ACTIVE_RECORDED_PLAN');
 const row=selected[0] as ContextRow;
 if(!UUID.test(row.id)||row.user_id!==userId||!Number.isSafeInteger(row.render_attempts)||row.render_attempts<1
  ||!row.render_started_at||!Number.isFinite(Date.parse(row.render_started_at))||Date.parse(row.render_started_at)>now
  ||now-Date.parse(row.render_started_at)>12*3600_000)return unknown('ATTEMPT_IDENTITY_OR_CLOCK_UNVERIFIED');
 // Reel stores image choices but not a complete, immutable worker-provider snapshot.
 // Do not use current process flags, reservations or completed outputs as its plan.
 if(product==='reels')return unknown('REEL_ATTEMPT_PROVIDER_SNAPSHOT_NOT_PERSISTED');
 try {
  if(!row.long_form_confirmed_at||!Number.isFinite(Date.parse(row.long_form_confirmed_at))||Date.parse(row.long_form_confirmed_at)>now)throw Error('invalid confirmation');
  const script=row.script_json as {beats?:ProductionPlanBeatInput[]};
  if(!Array.isArray(script?.beats)||!script.beats.length)throw Error('missing script');
  const stored=row.long_form_production_plan as {scriptHash?:unknown;confirmedAt?:string};
  if(typeof stored?.scriptHash!=='string'||!/^[a-f0-9]{16,128}$/.test(stored.scriptHash))throw Error('unpinned script');
  const plan=resolveExecutablePlan({confirmedAt:row.long_form_confirmed_at,plan:row.long_form_production_plan,beats:script.beats});
  // Exact existing demand builder, with the confirmed music provider rather than another process's choice.
  const demands=jobSupplyDemands({mode:'long_form',script_json:row.script_json,recorded_audio_path:null,long_form_production_plan:plan},plan.providers.voice,
   {...getFeatureFlags(),musicProvider:plan.providers.music});
  const footprint=recordedProviderFootprint('youtube',demands);
  if(footprint.state!=='KNOWN')throw Error('unknown demand');
  const fingerprint=createHash('sha256').update(JSON.stringify([row.id,row.render_attempts,row.render_started_at,row.long_form_confirmed_at,plan])).digest('hex');
  return {state:'KNOWN' as const,reason:'PERSISTED_CONFIRMED_ATTEMPT',fingerprint,providers:footprint.providers,demands};
 }catch{return unknown('CONFIRMED_PLAN_OR_SCRIPT_UNVERIFIED');}
}
export async function productionContextResponse(deps:{user:()=>Promise<User|null>;rows:(userId:string)=>Promise<unknown>;
 resources:()=>Promise<unknown>;selectionRows?:(userId:string)=>Promise<SelectionRows>;sha:string|undefined;env?:Record<string,string|undefined>;now?:number}) {
 const headers={'Cache-Control':'private, no-store, max-age=0',Vary:'Cookie, Authorization'};
 try {
  const user=await deps.user();
  if(!user)return Response.json({error:'unauthenticated'},{status:401,headers});
  if(!UUID.test(user.id)||!isBetaQaUser(user,deps.env??process.env))return Response.json({error:'forbidden'},{status:403,headers});
  if(!SHA.test(deps.sha??''))return Response.json({error:'deployment unverified'},{status:503,headers});
  const now=deps.now??Date.now();if(!Number.isFinite(now))throw Error('clock');
  let rows:unknown;try{rows=await deps.rows(user.id);}catch{rows=null;}
  const contexts=Object.fromEntries(PRODUCTS.map(p=>[p,recordedAttemptContext(p,rows,user.id,now)]));
  let selectedRows:SelectionRows|null=null;
  if(deps.selectionRows)try{selectedRows=await deps.selectionRows(user.id);}catch{/* Failure never admits a plan. */}
  const selections=selectedContexts(selectedRows,user.id,now);
  if(Object.values(selections).some(s=>s.state==='RECORDED_SELECTION')){
   let again:SelectionRows|null=null;try{again=await deps.selectionRows!(user.id);}catch{/* fail closed */}
   const readback=selectedContexts(again,user.id,now);
   for(const product of ['reels','audio-podcast','video-podcast'] as const){
    const before=selections[product],after=readback[product];
    if(before.state==='RECORDED_SELECTION'&&(after.state!=='RECORDED_SELECTION'||before.fingerprint!==after.fingerprint))selections[product]={state:'UNKNOWN',reason:'SELECTED_PLAN_CHANGED_DURING_OBSERVATION'};
   }
  }
  // Avoid any Sentinel/financial read unless an actual confirmed plan needs observation.
  let resources:unknown=null;
  if(Object.values(contexts).some(c=>c.state==='KNOWN'))try{resources=await deps.resources();}catch{/* UNKNOWN, never zero or READY */}
  if(Object.values(contexts).some(c=>c.state==='KNOWN')){
   let readback:unknown;try{readback=await deps.rows(user.id);}catch{readback=null;}
   for(const product of PRODUCTS){
    const before=contexts[product];if(before.state!=='KNOWN')continue;
    const after=recordedAttemptContext(product,readback,user.id,now);
    if(after.state!=='KNOWN'||after.fingerprint!==before.fingerprint)contexts[product]=unknown('ATTEMPT_CHANGED_DURING_OBSERVATION');
   }
  }
  const products=Object.fromEntries(PRODUCTS.map(product=>{
   const c=contexts[product];
   if(c.state!=='KNOWN'){const selection=product==='youtube'?null:selections[product];return [product,selection?.state==='RECORDED_SELECTION'?{state:'UNKNOWN',reason:'SELECTED_PLAN_EXECUTION_UNVERIFIED',selection}:deps.selectionRows&&selection?.state==='UNKNOWN'?{state:'UNKNOWN',reason:selection.reason}:c];}
   const ready=sentinelStatus(200,resources,now)==='READ'&&providerReadiness(product,resources,c.demands);
   return [product,{state:'KNOWN',reason:c.reason,fingerprint:c.fingerprint,providers:c.providers,
    paidEnvelopeState:sentinelStatus(200,resources,now)!=='READ'?'UNKNOWN':ready?'READY':'BLOCKED',
    executionReadiness:'UNKNOWN',executionReason:'EXECUTION_DEPENDENCIES_UNVERIFIED'}];
  }));
  return Response.json({version:'production-plan-context/1',scope:'READ_ONLY_NOT_ATOMIC_ADMISSION',sha:deps.sha,observedAt:new Date(now).toISOString(),products},{headers});
 }catch{return Response.json({error:'context unavailable'},{status:503,headers});}
}
/** Consume only the app's fresh projection for the exact SHA being inspected. No DTO enters the journal. */
export function contextResourceObservation(data:unknown,product:Product,sha:string|null,now=Date.now()): {state:'UNKNOWN'|'READY'|'BLOCKED';reason:string;planState?:'KNOWN'|'RECORDED_SELECTION';paidEnvelopeState?:string} {
 const d=data as {version?:string;scope?:string;sha?:string;observedAt?:string;products?:Record<Product,{state?:string;reason?:string;fingerprint?:string;providers?:unknown;paidEnvelopeState?:string;executionReadiness?:string;executionReason?:string}>}|null;
 const age=now-Date.parse(d?.observedAt??'');
 if(!sha||!SHA.test(sha)||d?.version!=='production-plan-context/1'||d.scope!=='READ_ONLY_NOT_ATOMIC_ADMISSION'||d.sha!==sha||!Number.isFinite(age)||age<0||age>60_000)return unknown('PRODUCTION_PLAN_UNVERIFIED');
 const c=d.products?.[product];
 if(c?.state==='UNKNOWN'&&['NO_ACTIVE_SELECTED_PLAN','SELECTED_PLAN_QUERY_FAILED','MULTIPLE_ACTIVE_SELECTIONS','SELECTION_IDENTITY_OR_CLOCK_UNVERIFIED','SELECTION_EVIDENCE_INVALID','SELECTED_PLAN_UNVERIFIED','SELECTED_PLAN_CHANGED_DURING_OBSERVATION'].includes(c.reason??''))return unknown(c.reason!);
 const selected=(c as {selection?:unknown}|undefined)?.selection;
 if(c?.state==='UNKNOWN'&&c.reason==='SELECTED_PLAN_EXECUTION_UNVERIFIED'&&publicSelection(selected)&&({reels:'VIDEO_REQUEST','audio-podcast':'AUDIO_IMMUTABLE_AUTHORIZATION','video-podcast':'STUDIO_SPEC'} as Record<string,string>)[product]===selected.source)return {state:'UNKNOWN',reason:'SELECTED_PLAN_EXECUTION_UNVERIFIED',planState:'RECORDED_SELECTION'};
 if(c?.state!=='KNOWN'||!SHA256.test(c.fingerprint??'')||!Array.isArray(c.providers)||!c.providers.length||c.providers.length>16
  ||c.providers.some(p=>typeof p!=='string'||![...PRODUCT_PROVIDER_IMPACT[product],'beatoven','veo','runway'].includes(p as never))
  ||new Set(c.providers).size!==c.providers.length||!['READY','BLOCKED','UNKNOWN'].includes(c.paidEnvelopeState??'')||c.executionReadiness!=='UNKNOWN'||c.executionReason!=='EXECUTION_DEPENDENCIES_UNVERIFIED')return unknown('PRODUCTION_PLAN_UNVERIFIED');
 // An envelope omits free APIs, Storage and some worker paths. Never promote it to whole execution readiness.
 return {state:'UNKNOWN' as const,reason:'EXECUTION_DEPENDENCIES_UNVERIFIED',planState:'KNOWN' as const,paidEnvelopeState:c.paidEnvelopeState};
}
const SHA256=/^[a-f0-9]{64}$/;

export type LevelAOperationalReadiness = {
  levelA: 'READY' | 'BLOCKED' | 'UNKNOWN';
  levelB: 'DENIED' | 'NOT_APPLICABLE';
  reason: string;
  idleQaAccount: boolean;
  requiresActivePlan: false;
  http200AloneAuthorizesExecution: false;
};

/** ONLY confirmed empty query results may classify a QA account as idle. Failed/null/invalid/ambiguous queries NEVER count as idle. */
const IDLE_QA_REASONS = new Set([
  'NO_ACTIVE_RECORDED_PLAN',
  'NO_ACTIVE_SELECTED_PLAN',
]);

/**
 * NIVEL A — Disponibilidad operativa de solo lectura (sin exigir trabajo activo).
 * Separa explícitamente la salud operativa del sistema (Nivel A) de la admisión
 * atómica para ejecutar generaciones pagadas (Nivel B).
 *
 * REGLAS ESTRICTAS:
 * - HTTP 200 NUNCA basta por sí solo: exige Sentinel === 'READ' (OIDC verificado).
 * - Exige contrato `production-plan-context/1`, scope `READ_ONLY_NOT_ATOMIC_ADMISSION`,
 *   SHA exacto coincidente con el build desplegado y frescura <= 60 s.
 * - Si la cuenta QA está en reposo (`NO_ACTIVE_RECORDED_PLAN` o `NO_ACTIVE_SELECTED_PLAN` tras consulta exitosa vacía),
 *   Nivel A puede ser `READY` mientras Nivel B permanece estrictamente `NOT_APPLICABLE`.
 * - Cualquier evidencia caducada, SHA incorrecto, error de observación, estado alterado,
 *   o `paidEnvelopeState` no-READY en un intento conocido bloquea Nivel A.
 */
export function evaluateLevelAOperationalReadiness(input: {
  sentinel: 'READ' | 'BLOCKED' | string;
  contextStatus: number;
  contextData: unknown;
  product: Product;
  sha: string | null;
  now?: number;
}): LevelAOperationalReadiness {
  const now = input.now ?? Date.now();
  const base = {
    requiresActivePlan: false as const,
    http200AloneAuthorizesExecution: false as const,
  };

  if (input.sentinel !== 'READ') {
    return {
      ...base,
      levelA: 'BLOCKED',
      levelB: 'DENIED',
      reason: 'SENTINEL_UNVERIFIED',
      idleQaAccount: false,
    };
  }

  if (input.contextStatus !== 200 || !input.contextData || typeof input.contextData !== 'object') {
    return {
      ...base,
      levelA: 'UNKNOWN',
      levelB: 'DENIED',
      reason: 'PRODUCTION_PLAN_UNVERIFIED',
      idleQaAccount: false,
    };
  }

  const d = input.contextData as {
    version?: string;
    scope?: string;
    sha?: string;
    observedAt?: string;
    products?: Record<Product, {
      state?: string;
      reason?: string;
      fingerprint?: string;
      providers?: unknown;
      paidEnvelopeState?: string;
      executionReadiness?: string;
      executionReason?: string;
    }>;
  };

  const age = now - Date.parse(d.observedAt ?? '');
  if (!input.sha || !SHA.test(input.sha) || d.sha !== input.sha) {
    return {
      ...base,
      levelA: 'BLOCKED',
      levelB: 'DENIED',
      reason: 'SHA_MISMATCH',
      idleQaAccount: false,
    };
  }
  if (d.version !== 'production-plan-context/1' || d.scope !== 'READ_ONLY_NOT_ATOMIC_ADMISSION') {
    return {
      ...base,
      levelA: 'BLOCKED',
      levelB: 'DENIED',
      reason: 'PRODUCTION_PLAN_UNVERIFIED',
      idleQaAccount: false,
    };
  }
  if (!Number.isFinite(age) || age < 0 || age > 60_000) {
    return {
      ...base,
      levelA: 'BLOCKED',
      levelB: 'DENIED',
      reason: 'EVIDENCE_EXPIRED',
      idleQaAccount: false,
    };
  }

  const c = d.products?.[input.product];
  if (!c) {
    return {
      ...base,
      levelA: 'UNKNOWN',
      levelB: 'DENIED',
      reason: 'PRODUCTION_PLAN_UNVERIFIED',
      idleQaAccount: false,
    };
  }

  if (c.state === 'UNKNOWN' && IDLE_QA_REASONS.has(c.reason ?? '')) {
    return {
      ...base,
      levelA: 'READY',
      levelB: 'NOT_APPLICABLE',
      reason: c.reason!,
      idleQaAccount: true,
    };
  }

  const obs = contextResourceObservation(input.contextData, input.product, input.sha, now);
  if (obs.planState === 'KNOWN') {
    if (obs.paidEnvelopeState === 'READY') {
      return {
        ...base,
        levelA: 'READY',
        levelB: 'DENIED',
        reason: 'EXECUTION_DEPENDENCIES_UNVERIFIED',
        idleQaAccount: false,
      };
    }
    return {
      ...base,
      levelA: obs.paidEnvelopeState === 'BLOCKED' ? 'BLOCKED' : 'UNKNOWN',
      levelB: 'DENIED',
      reason: obs.paidEnvelopeState === 'BLOCKED' ? 'BALANCE_OR_CAPACITY_BLOCKED' : 'RESOURCE_EVIDENCE_UNKNOWN',
      idleQaAccount: false,
    };
  }

  if (obs.planState === 'RECORDED_SELECTION') {
    return {
      ...base,
      levelA: 'READY',
      levelB: 'DENIED',
      reason: 'SELECTED_PLAN_EXECUTION_UNVERIFIED',
      idleQaAccount: false,
    };
  }

  return {
    ...base,
    levelA: 'UNKNOWN',
    levelB: 'DENIED',
    reason: obs.reason,
    idleQaAccount: false,
  };
}

