import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { computeProductionPlan, REAL_LONG_FORM_PROVIDER_NAMES } from '../../video/long-form/production-plan';
import { documentary180sFixture } from '../../video/long-form/test-fixtures';
import { recordedAttemptContext, productionContextResponse, contextResourceObservation, type ContextRow } from './production-context';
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
