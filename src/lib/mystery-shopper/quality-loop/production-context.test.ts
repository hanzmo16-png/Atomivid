import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { computeProductionPlan, REAL_LONG_FORM_PROVIDER_NAMES } from '../../video/long-form/production-plan';
import { documentary180sFixture } from '../../video/long-form/test-fixtures';
import { recordedAttemptContext, productionContextResponse, contextResourceObservation, evaluateLevelAOperationalReadiness, type ContextRow } from './production-context';
import { allowBrowserRequest } from './policy';
const owner='00000000-0000-4000-8000-000000000001',id='00000000-0000-4000-8000-000000000002';
const now=Date.parse('2026-12-02T18:00:00Z'),sha='a'.repeat(40),env={BETA_QA_USER_IDS:owner};
const user={id:owner,email_confirmed_at:'2026-01-01T00:00:00Z'};
function row():ContextRow {
 const script=documentary180sFixture();
 const plan=computeProductionPlan({beats:script.beats,topic:script.topic,strategy:'balanced',providers:REAL_LONG_FORM_PROVIDER_NAMES,aiVideoEnabled:false});
 return {id,user_id:owner,mode:'long_form',status:'processing',render_attempts:1,render_started_at:new Date(now-60_000).toISOString(),long_form_confirmed_at:new Date(now-120_000).toISOString(),long_form_production_plan:plan,script_json:script};
}
const snapshot=(providers:readonly string[])=>({observedAt:new Date(now).toISOString(),admission:[],sentinel:{accountingScope:'READ_ONLY_NOT_ATOMIC_ADMISSION',accounts:providers.map(p=>({providers:[p],balanceStatus:'REAL',operationalLevel:'GREEN',free:1})),resources:[{resource:'workers',state:'VERIFIED',used:0,limit:2}]}});
test('persisted confirmed Long Form selects actual providers and hashes the attempt without leaking content',()=>{
 const r=row(),before=structuredClone(r);const c=recordedAttemptContext('youtube',[r],owner,now);
 assert.equal(c.state,'KNOWN');if(c.state!=='KNOWN')assert.fail();
 assert.ok(c.providers.includes('elevenlabs'));assert.ok(c.providers.includes('openai'));assert.ok(!c.providers.includes('flux'));assert.ok(!c.providers.includes('recraft'));assert.match(c.fingerprint,/^[a-f0-9]{64}$/);assert.deepEqual(r,before);
 const next=recordedAttemptContext('youtube',[{...r,render_attempts:2}],owner,now);assert.notDeepEqual(next,c);
});
test('missing, ambiguous, truncated, different-owner and invalid attempts fail closed',()=>{
 const r=row();
 for(const rows of [null,[],[r,r],[r,r,r,r],[{...r,user_id:id}],[{...r,id:'invalid'}],[{...r,render_attempts:0}],[{...r,render_started_at:new Date(now+1).toISOString()}],[{...r,render_started_at:new Date(now-13*3600_000).toISOString()}],[{...r,status:'completed'}]])assert.equal(recordedAttemptContext('youtube',rows,owner,now).state,'UNKNOWN');
});
test('missing confirmation, corrupted plan and changed narration of the same length cannot certify a plan',()=>{
 const r=row(),script=structuredClone(r.script_json) as ReturnType<typeof documentary180sFixture>;
 script.beats[0].narration='X'+script.beats[0].narration.slice(1);
 for(const patch of [{long_form_confirmed_at:null},{long_form_confirmed_at:new Date(now+1).toISOString()},{long_form_production_plan:{}},{script_json:script},{long_form_production_plan:{...(r.long_form_production_plan as object),scriptHash:undefined}},{long_form_production_plan:{...(r.long_form_production_plan as object),version:999}}])assert.equal(recordedAttemptContext('youtube',[{...r,...patch}],owner,now).state,'UNKNOWN');
});
test('other modules never inherit Long Form, a reservation or an old completed asset as their plan',()=>{
 const r=row();
 for(const product of ['reels','audio-podcast','video-podcast'] as const){
  const c=recordedAttemptContext(product,[{...r,mode:'visual'}],owner,now);assert.equal(c.state,'UNKNOWN');assert.doesNotMatch(JSON.stringify(c),/READY|demands|providers/);
 }
});
test('anonymous and non-QA accounts are denied before any data or resource read',async()=>{
 let reads=0;const base={rows:async()=>{reads++;return [row()];},resources:async()=>{reads++;return {};},sha,now,env};
 for(const [u,status] of [[null,401],[{...user,id},403],[{id:owner},403]] as const){const r=await productionContextResponse({...base,user:async()=>u});assert.equal(r.status,status);assert.equal(r.headers.get('Cache-Control'),'private, no-store, max-age=0');}
 assert.equal(reads,0);
});
test('response projects only amount-free observation, not reservation/admission or a private row',async()=>{
 const raw=row(),c=recordedAttemptContext('youtube',[raw],owner,now);assert.equal(c.state,'KNOWN');if(c.state!=='KNOWN')assert.fail();
 const response=await productionContextResponse({user:async()=>user,rows:async uid=>{assert.equal(uid,owner);return [raw];},resources:async()=>snapshot(c.providers),sha,now,env});
 const data=await response.json();assert.equal(data.products.youtube.paidEnvelopeState,'READY');
 assert.equal(contextResourceObservation(data,'youtube',sha,now).state,'UNKNOWN');
 assert.equal(contextResourceObservation(data,'youtube',sha,now).reason,'EXECUTION_DEPENDENCIES_UNVERIFIED');
 assert.equal(data.products.youtube.executionReadiness,'UNKNOWN','paid envelope cannot certify Pexels, Storage or execution');
 assert.doesNotMatch(JSON.stringify(data),/reserved|demands|units|free|balance|script_json|narration|user_id|00000000/);
 assert.equal(data.scope,'READ_ONLY_NOT_ATOMIC_ADMISSION');
});
test('unknown attempt does not trigger even a resource/financial read',async()=>{
 let reads=0;const r=await productionContextResponse({user:async()=>user,rows:async()=>[],resources:async()=>{reads++;return {};},sha,now,env});
 assert.equal(r.status,200);assert.equal(reads,0);assert.equal(contextResourceObservation(await r.json(),'youtube',sha,now).state,'UNKNOWN');
});
test('query failure, resource outage, unknown balances and exhausted workers never become READY',async()=>{
 const full=snapshot(['elevenlabs','openai']);
 const exhausted=structuredClone(full);exhausted.sentinel.resources[0].used=2;
 const unknownBalance=structuredClone(full);unknownBalance.sentinel.accounts[0].balanceStatus='UNKNOWN';
 for(const resources of [null,{},snapshot([]),exhausted,unknownBalance,{...full,observedAt:'2000-01-01T00:00:00Z'}]){
  const r=await productionContextResponse({user:async()=>user,rows:async()=>[row()],resources:async()=>resources,sha,now,env});const data=await r.json();assert.notEqual(data.products.youtube.paidEnvelopeState,'READY');assert.notEqual(contextResourceObservation(data,'youtube',sha,now).state,'READY');
 }
 const r=await productionContextResponse({user:async()=>user,rows:async()=>{throw Error('private query');},resources:async()=>assert.fail(),sha,now,env});assert.doesNotMatch(await r.text(),/private query/);
});
test('consumer refuses missing/foreign SHA, stale/future clock, fake provider, malformed hash and forged green catalogs',()=>{
 const base={version:'production-plan-context/1',scope:'READ_ONLY_NOT_ATOMIC_ADMISSION',sha,observedAt:new Date(now).toISOString(),products:{youtube:{state:'KNOWN',reason:'PERSISTED_CONFIRMED_ATTEMPT',fingerprint:'f'.repeat(64),providers:['elevenlabs'],paidEnvelopeState:'READY',executionReadiness:'UNKNOWN',executionReason:'EXECUTION_DEPENDENCIES_UNVERIFIED'}}};
 assert.equal(contextResourceObservation(base,'youtube',sha,now).state,'UNKNOWN');
 assert.equal(contextResourceObservation(base,'youtube',sha,now).reason,'EXECUTION_DEPENDENCIES_UNVERIFIED');
 for(const d of [{},{...base,sha:'b'.repeat(40)},{...base,scope:'ATOMIC_ADMISSION'},{...base,observedAt:new Date(now-60_001).toISOString()},{...base,observedAt:new Date(now+1).toISOString()},{...base,products:{youtube:{...base.products.youtube,providers:['runpod']}}},{...base,products:{youtube:{...base.products.youtube,fingerprint:'invalid'}}}])assert.equal(contextResourceObservation(d,'youtube',sha,now).state,'UNKNOWN');
});
test('browser route is exact authenticated GET only; no context writes, URL parameters or cross-origin access',()=>{
 const r={origin:'https://atomicvid.app',url:'https://atomicvid.app/api/mystery-shopper/production-context',method:'GET',authenticated:true,resourceType:'fetch'};
 assert.equal(allowBrowserRequest(r),true);
 for(const patch of [{authenticated:false},{method:'POST'},{method:'HEAD'},{url:r.url+'?user=other'},{url:r.url+'#private'},{url:'https://evil.test/api/mystery-shopper/production-context'}])assert.equal(allowBrowserRequest({...r,...patch}),false);
});
test('route uses session RLS and explicit ownership, bounded SELECT only and existing QA gate',()=>{
 const source=readFileSync('src/app/api/mystery-shopper/production-context/route.ts','utf8');
 assert.match(source,/client\.auth\.getUser\(\)/);assert.match(source,/client\.from\('video_requests'\)/);assert.match(source,/\.eq\('user_id',userId\)/);assert.match(source,/\.limit\(4\)/);
 assert.doesNotMatch(source,/\.(insert|update|upsert|delete|rpc)\(/);assert.doesNotMatch(source,/refresh|reserve|dispatch|generateContent/);
});

test('readback fences a changed or interrupted attempt after resource observation',async()=>{
 let reads=0;const first=row();
 const r=await productionContextResponse({user:async()=>user,rows:async()=>++reads===1?[first]:[{...first,render_attempts:2}],resources:async()=>snapshot(['elevenlabs','openai']),sha,now,env});
 const data=await r.json();assert.equal(reads,2);assert.equal(data.products.youtube.state,'UNKNOWN');assert.equal(data.products.youtube.reason,'ATTEMPT_CHANGED_DURING_OBSERVATION');
});

// New readers use existing persisted contracts, never current worker flags or a fabricated snapshot.
import { audioContract, audioDemand } from '../../audio-studio/paid-supply-port';
import { newProject } from '../../audio-studio/model';
import { StudioSpec, STUDIO_VERSION } from '../../podcast/v3/spec';
import { reelSelection, audioSelection, studioSelection, selectedContexts } from './selected-context';
function audioRow(){
 let p=newProject({id,ownerId:owner,now:new Date(now-120_000).toISOString()});
 p={...p,script:'Guion sintético para validar el contrato, sin proveedor.',generation:{...p.generation,authorization:{usd:1,revision:p.revision,model:p.ttsModel,at:new Date(now-60_000).toISOString(),spentBefore:0}}};
 const c=audioContract(p),d=audioDemand(p,'d'.repeat(64),30,.01);
 return {auth_ref:c.ref,project_key:c.root,attempt:1,facts:c.facts,manifest:[d],status:'ACTIVE',created_at:new Date(now-60_000).toISOString()};
}
function reelRow(){return {...row(),mode:'visual',script_json:{segments:[{text:'Guion sintético',visualQuery:'mountain'}]},reel_image_source:'flux'};}
function studioRow(){return {id,user_id:owner,mode:'narracion',status:'generating',authorized_at:new Date(now-120_000).toISOString(),run_started_at:new Date(now-60_000).toISOString(),spec:StudioSpec.parse({version:STUDIO_VERSION,mode:'narracion',title:'Synthetic title',script:'Narración sintética suficientemente larga para el contrato.',target_minutes:1,participants:[{id:'A',name:'Synthetic host',voice_id:'syntheticvoice'}],visual:{provider:'recraft'},music:{},budget_usd:1})};}
test('three real persisted contract adapters distinguish selection from execution with no mutations',()=>{
 const rows={reels:[reelRow()],audio:[audioRow()],studio:[studioRow()]},before=structuredClone(rows);
 const c=selectedContexts(rows,owner,now);
 for(const s of Object.values(c)){assert.equal(s.state,'RECORDED_SELECTION');assert.match(JSON.stringify(s),/[a-f0-9]{64}/);assert.doesNotMatch(JSON.stringify(s),/usd|manifest|ownerId|voice_id|Guion|READY|00000000/);}
 assert.deepEqual(rows,before);
 assert.equal(c.reels.state==='RECORDED_SELECTION'&&c.reels.selectedProviders[0],'flux');
 assert.equal(c['audio-podcast'].state==='RECORDED_SELECTION'&&c['audio-podcast'].selectedProviders[0],'elevenlabs');
 assert.equal(c['video-podcast'].state==='RECORDED_SELECTION'&&c['video-podcast'].selectedProviders[0],'recraft');
});
test('Postgres jsonb property reordering does not invalidate an authentic immutable audio reference',()=>{
 const r=audioRow();r.facts=Object.fromEntries(Object.entries(r.facts).reverse()) as typeof r.facts;
 assert.equal(audioSelection([r],owner,now).state,'RECORDED_SELECTION');
});
test('audio reader rejects foreign ownership, tampering, duplicates, invalid manifest, stale and future authorization',()=>{
 const r=audioRow();
 for(const patch of [{auth_ref:'0'.repeat(64)},{project_key:`audio:${id}:${id}`},{status:'CLOSED'},{attempt:0},{created_at:new Date(now+1).toISOString()},{manifest:[]},{manifest:[...r.manifest,...r.manifest]},{manifest:[{...r.manifest[0],provider:'openai'}]},{manifest:[{...r.manifest[0],characters:0}]},{manifest:[{...r.manifest[0],key:'audio_'+'0'.repeat(64)}]},{manifest:[{...r.manifest[0],usd:2}]},{facts:{...r.facts,fingerprint:'x'}},{facts:{...r.facts,ownerId:id}},{facts:{...r.facts,at:new Date(now-13*3600_000).toISOString()}}])assert.equal(audioSelection([{...r,...patch}],owner,now).state,'UNKNOWN');
 for(const rows of [null,{},[],[r,r],[r,r,r,r]])assert.equal(audioSelection(rows,owner,now).state,'UNKNOWN');
});
test('reel adapter accepts actual null/default schema values without inventing providers',()=>{
 for(const choice of [null,'default','recraft','flux']){
  const c=reelSelection([{...reelRow(),reel_image_source:choice}],owner,now);assert.equal(c.state,'RECORDED_SELECTION');
  if(c.state==='RECORDED_SELECTION')assert.deepEqual(c.selectedProviders,['recraft','flux'].includes(String(choice))?[choice]:[]);
 }
 for(const patch of [{reel_image_source:'stock'},{reel_image_source:undefined},{script_json:{segments:[]}},{status:'completed'},{render_attempts:0},{user_id:id},{render_started_at:new Date(now+1).toISOString()}])assert.equal(reelSelection([{...reelRow(),...patch}],owner,now).state,'UNKNOWN');
});
test('studio adapter validates explicit selected source, owner, authorization and clock; excludes audio-only output',()=>{
 const r=studioRow();
 for(const patch of [{user_id:id},{status:'ready'},{run_started_at:new Date(now-180_000).toISOString()},{authorized_at:new Date(now+1).toISOString()},{spec:{...r.spec,visual:{}}},{spec:{...r.spec,output:'audio'}},{spec:{...r.spec,version:'unknown'}},{spec:{...r.spec,participants:[]}}])assert.equal(studioSelection([{...r,...patch}],owner,now).state,'UNKNOWN');
});
test('selected contexts are served with provenance and cannot promote paid envelopes or execution to READY',async()=>{
 let calls=0,resources=0;const selections={reels:[reelRow()],audio:[audioRow()],studio:[studioRow()]};
 const r=await productionContextResponse({user:async()=>user,rows:async()=>[],selectionRows:async uid=>{assert.equal(uid,owner);calls++;return selections;},resources:async()=>{resources++;return {};},sha,now,env});
 const data=await r.json();assert.equal(calls,2);assert.equal(resources,0);
 for(const product of ['reels','audio-podcast','video-podcast'] as const){
  assert.equal(data.products[product].state,'UNKNOWN');assert.equal(data.products[product].reason,'SELECTED_PLAN_EXECUTION_UNVERIFIED');
  assert.deepEqual(contextResourceObservation(data,product,sha,now),{state:'UNKNOWN',reason:'SELECTED_PLAN_EXECUTION_UNVERIFIED',planState:'RECORDED_SELECTION'});
 }
 assert.doesNotMatch(JSON.stringify(data),/usd|manifest|script_json|ownerId|00000000|Guion|voice_id/);
});
test('selected context readback rejects a changed authorization, specification, choice or disappeared row',async()=>{
 for(const replacement of [{reels:[],audio:[],studio:[]},{reels:[{...reelRow(),reel_image_source:'recraft'}],audio:[{...audioRow(),attempt:2}],studio:[{...studioRow(),spec:{...studioRow().spec,title:'Changed'}}]}]){
  let n=0;const r=await productionContextResponse({user:async()=>user,rows:async()=>[],selectionRows:async()=>++n===1?{reels:[reelRow()],audio:[audioRow()],studio:[studioRow()]}:replacement,resources:async()=>assert.fail(),sha,now,env});
  const d=await r.json();for(const p of ['reels','audio-podcast','video-podcast'] as const){assert.equal(d.products[p].selection,undefined);assert.equal(d.products[p].reason,'SELECTED_PLAN_CHANGED_DURING_OBSERVATION');}
 }
});
test('new readers cannot run for anonymous, non-QA or malformed owner identifiers',async()=>{
 for(const u of [null,{...user,id},{...user,id:'%'}]){
  const r=await productionContextResponse({user:async()=>u,rows:async()=>assert.fail(),selectionRows:async()=>assert.fail(),resources:async()=>assert.fail(),sha,now,env:{BETA_QA_USER_IDS:'%'}});assert.ok([401,403].includes(r.status));
 }
});
test('consumer refuses a source from a different product, missing hash, stale SHA and forged readiness',()=>{
 const selection=reelSelection([reelRow()],owner,now);
 const base={version:'production-plan-context/1',scope:'READ_ONLY_NOT_ATOMIC_ADMISSION',sha,observedAt:new Date(now).toISOString(),products:{reels:{state:'UNKNOWN',reason:'SELECTED_PLAN_EXECUTION_UNVERIFIED',selection}}};
 for(const patch of [{source:'AUDIO_IMMUTABLE_AUTHORIZATION'},{fingerprint:'x'},{selectedProviders:['runpod']},{state:'READY'}]){
  const d={...base,products:{reels:{...base.products.reels,selection:{...selection,...patch}}}};assert.equal(contextResourceObservation(d,'reels',sha,now).reason,'PRODUCTION_PLAN_UNVERIFIED');
 }
 assert.equal(contextResourceObservation(base,'reels','b'.repeat(40),now).reason,'PRODUCTION_PLAN_UNVERIFIED');
});
test('new route confines all additional SELECTs to the owner and never invokes payment or mutation APIs',()=>{
 const s=readFileSync('src/app/api/mystery-shopper/production-context/route.ts','utf8');
 assert.match(s,/\.like\('project_key',`audio:\$\{userId\}:%`\)/);assert.match(s,/\.from\('podcast_studio_episodes'\)/);assert.match(s,/Promise\.allSettled/);
 assert.doesNotMatch(s,/\.(insert|update|upsert|delete|rpc|download|upload|createSignedUrl)\(/);
 assert.equal((s.match(/\.limit\(4\)/g)??[]).length,1);assert.equal((s.match(/\.limit\(2\)/g)??[]).length,3);
});

test('an audio source cannot claim image providers, even as selection-only context',()=>{
 const selection=audioSelection([audioRow()],owner,now);
 const d={version:'production-plan-context/1',scope:'READ_ONLY_NOT_ATOMIC_ADMISSION',sha,observedAt:new Date(now).toISOString(),products:{'audio-podcast':{state:'UNKNOWN',reason:'SELECTED_PLAN_EXECUTION_UNVERIFIED',selection:{...selection,selectedProviders:['flux']}}}};
 assert.equal(contextResourceObservation(d,'audio-podcast',sha,now).reason,'PRODUCTION_PLAN_UNVERIFIED');
});

test('minimal SELECT projections retain selection evidence without reading scripts or segment manifests',()=>{
 const reel=reelRow() as Partial<ReturnType<typeof reelRow>>;delete reel.script_json;
 const audio=audioRow() as Partial<ReturnType<typeof audioRow>>;delete audio.manifest;
 const old=studioRow(),studio={id:old.id,user_id:old.user_id,mode:old.mode,status:old.status,authorized_at:old.authorized_at,run_started_at:old.run_started_at,updated_at:new Date(now-1000).toISOString(),spec_version:old.spec.version,spec_mode:old.spec.mode,visual_provider:old.spec.visual.provider,output:old.spec.output};
 for(const c of [reelSelection([reel],owner,now),audioSelection([audio],owner,now),studioSelection([studio],owner,now)])assert.equal(c.state,'RECORDED_SELECTION');
 for(const patch of [{spec_version:'unknown'},{spec_mode:'avatar'},{output:'audio'},{visual_provider:'unverified'},{updated_at:new Date(now+1).toISOString()}])assert.equal(studioSelection([{...studio,...patch}],owner,now).state,'UNKNOWN');
 const source=readFileSync('src/app/api/mystery-shopper/production-context/route.ts','utf8');
 const selected=source.slice(source.indexOf('selectionRows:'));
 assert.doesNotMatch(selected,/select\('[^']*(?:script_json|,manifest|,spec,)/);
 assert.match(selected,/visual_provider:spec->visual->>provider/);
 const longFormReader=source.slice(0,source.indexOf('selectionRows:'));assert.match(longFormReader,/\.eq\('mode','long_form'\)/);assert.doesNotMatch(longFormReader,/\.in\('mode'/);
});

test('Level A READY on idle QA account keeps Level B strictly NOT_APPLICABLE across all 4 products',async()=>{
 const r=await productionContextResponse({
  user:async()=>user,
  rows:async()=>[],
  selectionRows:async()=>({reels:[],audio:[],studio:[]}),
  resources:async()=>assert.fail('idle QA must not trigger financial reads'),
  sha,now,env,
 });
 assert.equal(r.status,200);
 const data=await r.json();
 for(const product of ['youtube','reels','audio-podcast','video-podcast'] as const){
  const res=evaluateLevelAOperationalReadiness({sentinel:'READ',contextStatus:200,contextData:data,product,sha,now});
  assert.equal(res.levelA,'READY',`${product} idle QA should pass Level A`);
  assert.equal(res.levelB,'NOT_APPLICABLE',`${product} idle QA must never admit Level B`);
  assert.equal(res.idleQaAccount,true);
  assert.equal(res.requiresActivePlan,false);
  assert.equal(res.http200AloneAuthorizesExecution,false);
  // Existing Level B invariant remains strictly UNKNOWN
  assert.equal(contextResourceObservation(data,product,sha,now).state,'UNKNOWN');
 }
});

test('Level A fails closed without Sentinel READ, on expired/future clock, wrong SHA, forged scope, or non-200 HTTP',()=>{
 const idle={version:'production-plan-context/1',scope:'READ_ONLY_NOT_ATOMIC_ADMISSION',sha,observedAt:new Date(now).toISOString(),products:{youtube:{state:'UNKNOWN',reason:'NO_ACTIVE_RECORDED_PLAN'},reels:{state:'UNKNOWN',reason:'SELECTED_PLAN_UNVERIFIED'},'audio-podcast':{state:'UNKNOWN',reason:'SELECTED_PLAN_UNVERIFIED'},'video-podcast':{state:'UNKNOWN',reason:'SELECTED_PLAN_UNVERIFIED'}}};
 // HTTP 200 without Sentinel READ is NEVER enough
 const noSent=evaluateLevelAOperationalReadiness({sentinel:'BLOCKED',contextStatus:200,contextData:idle,product:'youtube',sha,now});
 assert.equal(noSent.levelA,'BLOCKED');assert.equal(noSent.levelB,'DENIED');assert.equal(noSent.reason,'SENTINEL_UNVERIFIED');
 // Wrong SHA
 const wrongSha=evaluateLevelAOperationalReadiness({sentinel:'READ',contextStatus:200,contextData:{...idle,sha:'b'.repeat(40)},product:'youtube',sha,now});
 assert.equal(wrongSha.levelA,'BLOCKED');assert.equal(wrongSha.levelB,'DENIED');assert.equal(wrongSha.reason,'SHA_MISMATCH');
 // Expired & future timestamps
 for(const ts of [new Date(now-60_001).toISOString(),new Date(now+1).toISOString()]){
  const stale=evaluateLevelAOperationalReadiness({sentinel:'READ',contextStatus:200,contextData:{...idle,observedAt:ts},product:'reels',sha,now});
  assert.equal(stale.levelA,'BLOCKED');assert.equal(stale.levelB,'DENIED');assert.equal(stale.reason,'EVIDENCE_EXPIRED');
 }
 // Forged scope
 const badScope=evaluateLevelAOperationalReadiness({sentinel:'READ',contextStatus:200,contextData:{...idle,scope:'ATOMIC_ADMISSION'},product:'reels',sha,now});
 assert.equal(badScope.levelA,'BLOCKED');assert.equal(badScope.levelB,'DENIED');
 // Non-200 HTTP
 for(const status of [0,401,403,404,500]){
  const err=evaluateLevelAOperationalReadiness({sentinel:'READ',contextStatus:status,contextData:idle,product:'youtube',sha,now});
  assert.equal(err.levelA,'UNKNOWN');assert.equal(err.levelB,'DENIED');
 }
});

test('Level A blocks on insufficient balance/capacity and never promotes Level B on active attempts',()=>{
 const knownBase={version:'production-plan-context/1',scope:'READ_ONLY_NOT_ATOMIC_ADMISSION',sha,observedAt:new Date(now).toISOString(),products:{youtube:{state:'KNOWN',reason:'PERSISTED_CONFIRMED_ATTEMPT',fingerprint:'f'.repeat(64),providers:['elevenlabs'],paidEnvelopeState:'READY',executionReadiness:'UNKNOWN',executionReason:'EXECUTION_DEPENDENCIES_UNVERIFIED'}}};
 const readyEnv=evaluateLevelAOperationalReadiness({sentinel:'READ',contextStatus:200,contextData:knownBase,product:'youtube',sha,now});
 assert.equal(readyEnv.levelA,'READY');assert.equal(readyEnv.levelB,'DENIED');assert.equal(readyEnv.idleQaAccount,false);
 const blockedEnv=evaluateLevelAOperationalReadiness({sentinel:'READ',contextStatus:200,contextData:{...knownBase,products:{youtube:{...knownBase.products.youtube,paidEnvelopeState:'BLOCKED'}}},product:'youtube',sha,now});
 assert.equal(blockedEnv.levelA,'BLOCKED');assert.equal(blockedEnv.levelB,'DENIED');assert.equal(blockedEnv.reason,'BALANCE_OR_CAPACITY_BLOCKED');
 const changed={...knownBase,products:{reels:{state:'UNKNOWN',reason:'SELECTED_PLAN_CHANGED_DURING_OBSERVATION'}}};
 const changedRes=evaluateLevelAOperationalReadiness({sentinel:'READ',contextStatus:200,contextData:changed,product:'reels',sha,now});
 assert.equal(changedRes.levelA,'UNKNOWN');assert.equal(changedRes.levelB,'DENIED');
});

test('query failures, multiple active rows, invalid evidence, ownership/clock mismatches and legacy catch-all NEVER count as idle QA',async()=>{
 const reasonOf=(s:ReturnType<typeof reelSelection>)=>{assert.equal(s.state,'UNKNOWN');if(s.state!=='UNKNOWN')assert.fail();return s.reason;};
 // Failed query (null) != empty array ([])
 assert.equal(reasonOf(reelSelection(null,owner,now)),'SELECTED_PLAN_QUERY_FAILED');
 assert.equal(reasonOf(audioSelection(null,owner,now)),'SELECTED_PLAN_QUERY_FAILED');
 assert.equal(reasonOf(studioSelection(null,owner,now)),'SELECTED_PLAN_QUERY_FAILED');
 // Confirmed empty array IS idle
 assert.equal(reasonOf(reelSelection([],owner,now)),'NO_ACTIVE_SELECTED_PLAN');
 assert.equal(reasonOf(audioSelection([],owner,now)),'NO_ACTIVE_SELECTED_PLAN');
 assert.equal(reasonOf(studioSelection([],owner,now)),'NO_ACTIVE_SELECTED_PLAN');
 // Multiple active rows
 assert.equal(reasonOf(reelSelection([reelRow(),reelRow()],owner,now)),'MULTIPLE_ACTIVE_SELECTIONS');
 assert.equal(reasonOf(audioSelection([audioRow(),audioRow()],owner,now)),'MULTIPLE_ACTIVE_SELECTIONS');
 assert.equal(reasonOf(studioSelection([studioRow(),studioRow()],owner,now)),'MULTIPLE_ACTIVE_SELECTIONS');
 // Identity / clock mismatch
 assert.equal(reasonOf(reelSelection([{...reelRow(),user_id:id}],owner,now)),'SELECTION_IDENTITY_OR_CLOCK_UNVERIFIED');
 assert.equal(reasonOf(audioSelection([{...audioRow(),created_at:new Date(now+5000).toISOString()}],owner,now)),'SELECTION_IDENTITY_OR_CLOCK_UNVERIFIED');
 assert.equal(reasonOf(studioSelection([{...studioRow(),user_id:id}],owner,now)),'SELECTION_IDENTITY_OR_CLOCK_UNVERIFIED');
 // Invalid evidence / corrupted hash
 assert.equal(reasonOf(reelSelection([{...reelRow(),reel_image_source:'stock'}],owner,now)),'SELECTION_EVIDENCE_INVALID');
 assert.equal(reasonOf(audioSelection([{...audioRow(),auth_ref:'0'.repeat(64)}],owner,now)),'SELECTION_EVIDENCE_INVALID');
 assert.equal(reasonOf(studioSelection([{...studioRow(),spec:{...studioRow().spec,output:'audio'}}],owner,now)),'SELECTION_EVIDENCE_INVALID');
 // Failed selection query through productionContextResponse must NOT become Level A READY
 const failResp=await productionContextResponse({
  user:async()=>user,
  rows:async()=>{throw Error('db down');},
  selectionRows:async()=>({reels:null,audio:null,studio:null}),
  resources:async()=>assert.fail('must not read resources on failed queries'),
  sha,now,env,
 });
 const failData=await failResp.json();
 assert.equal(evaluateLevelAOperationalReadiness({sentinel:'READ',contextStatus:200,contextData:failData,product:'youtube',sha,now}).levelA,'UNKNOWN');
 for(const p of ['reels','audio-podcast','video-podcast'] as const){
  assert.equal(failData.products[p].reason,'SELECTED_PLAN_QUERY_FAILED');
  const r=evaluateLevelAOperationalReadiness({sentinel:'READ',contextStatus:200,contextData:failData,product:p,sha,now});
  assert.notEqual(r.levelA,'READY',`${p} query failure must NEVER pass Level A`);
  assert.equal(r.idleQaAccount,false);
  assert.equal(r.levelB,'DENIED');
 }
 // Legacy catch-all SELECTED_PLAN_UNVERIFIED must NOT pass Level A anymore
 const legacy={version:'production-plan-context/1',scope:'READ_ONLY_NOT_ATOMIC_ADMISSION',sha,observedAt:new Date(now).toISOString(),products:{reels:{state:'UNKNOWN',reason:'SELECTED_PLAN_UNVERIFIED'}}};
 assert.notEqual(evaluateLevelAOperationalReadiness({sentinel:'READ',contextStatus:200,contextData:legacy,product:'reels',sha,now}).levelA,'READY');
});


