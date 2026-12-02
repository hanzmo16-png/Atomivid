import test from 'node:test';
import assert from 'node:assert/strict';
import { PRODUCT_PROVIDER_IMPACT, productProviderRequirements, providerReadiness, recordedProviderFootprint, productionProviderObservation } from './policy';
const off={longFormAiVideoEnabled:false,premiumClipsEnabled:false,videoProvider:'fixture'};
const demand=(provider:string)=>({provider,unit:'usd',units:1,usd:0.1,calls:1});
const observation=(providers:string[])=>({sentinel:{accounts:providers.map(provider=>({providers:[provider],operationalLevel:'GREEN',balanceStatus:'REAL',free:1})),resources:[{resource:'workers',state:'VERIFIED',used:0,limit:2}]},coverage:{workers:'all verified'}});

test('actual graph: scripts are Anthropic; Audio never needs OpenAI and Studio never needs a Runpod wallet',()=>{
 assert.ok(PRODUCT_PROVIDER_IMPACT.youtube.includes('anthropic'));
 assert.ok(PRODUCT_PROVIDER_IMPACT.reels.includes('anthropic'));
 assert.deepEqual(PRODUCT_PROVIDER_IMPACT['audio-podcast'],['elevenlabs','anthropic']);
 assert.deepEqual(PRODUCT_PROVIDER_IMPACT['video-podcast'],['elevenlabs','heygen','recraft']);
});
test('recorded job demands select exactly the pinned image option, not an AND or global OR',()=>{
 for(const provider of ['openai','recraft','flux']){
  const plan=[demand('anthropic'),demand('elevenlabs'),demand(provider)];
  assert.deepEqual(productProviderRequirements('youtube',off,plan),['anthropic','elevenlabs',provider].sort());
  assert.equal(providerReadiness('youtube',observation(['anthropic','elevenlabs',provider]),plan),true);
  assert.equal(providerReadiness('youtube',observation(['anthropic','elevenlabs',provider==='recraft'?'flux':'recraft']),plan),false);
 }
});
test('unknown, empty, malformed, unsupported or conflicting demands never become empty green readiness',()=>{
 for(const plan of [null,[],{},[demand('runpod')],[demand('recraft'),demand('flux')],[{...demand('recraft'),units:NaN}],[{...demand('recraft'),usd:-1}],[{...demand('recraft'),calls:0}]]){
  assert.equal(recordedProviderFootprint('youtube',plan).state,'UNKNOWN');
  assert.equal(providerReadiness('youtube',observation(['anthropic','openai','pexels','elevenlabs','recraft','flux']),plan),false);
 }
});
test('configured clip provider without allocated demands is not a dependency; actual clip demand must also be configured',()=>{
 const on={longFormAiVideoEnabled:true,premiumClipsEnabled:true,videoProvider:'veo'};
 assert.deepEqual(productProviderRequirements('youtube',on,[demand('recraft')]),['recraft']);
 assert.deepEqual(productProviderRequirements('youtube',on,[demand('veo')]),['veo']);
 assert.throws(()=>productProviderRequirements('youtube',off,[demand('veo')]),/UNVERIFIED/);
 assert.throws(()=>productProviderRequirements('youtube',on,[demand('runway')]),/UNVERIFIED/);
});
test('Audio and AV actual demands do not inherit unused image/avatar/script wallets',()=>{
 assert.equal(providerReadiness('audio-podcast',observation(['elevenlabs']),[demand('elevenlabs')]),true);
 assert.equal(providerReadiness('video-podcast',observation(['elevenlabs']),[demand('elevenlabs')]),true);
 assert.equal(providerReadiness('video-podcast',observation(['elevenlabs']),[demand('elevenlabs'),demand('heygen')]),false);
 assert.equal(providerReadiness('video-podcast',observation(['elevenlabs','heygen']),[demand('elevenlabs'),demand('heygen')]),true);
});
test('selecting a real provider never bypasses fresh funds, worker coverage, capacity or complete account evidence',()=>{
 const plan=[demand('elevenlabs')],good=observation(['elevenlabs']);
 for(const patch of [{balanceStatus:'UNKNOWN'},{balanceStatus:'STALE'},{balanceStatus:'ESTIMATED'},{free:null},{free:0},{operationalLevel:'RED'}]){
  const bad=structuredClone(good);Object.assign(bad.sentinel.accounts[0],patch);assert.equal(providerReadiness('audio-podcast',bad,plan),false);
 }
 assert.equal(providerReadiness('audio-podcast',{...good,coverage:{workers:'video_requests only; excludes separate Audio/Podcast workers'}},plan),false);
 const exhausted=structuredClone(good);exhausted.sentinel.resources[0].used=2;assert.equal(providerReadiness('audio-podcast',exhausted,plan),false);
 assert.equal(providerReadiness('audio-podcast',{version:'resource-sentinel-readiness/1',products:{'audio-podcast':{ready:true}}},plan),false);
});
test('footprint reports no balances, never mutates the persisted demand and never authorizes paid work',()=>{
 const plan=[demand('recraft')],before=structuredClone(plan),result=recordedProviderFootprint('youtube',plan);
 assert.deepEqual(plan,before);assert.deepEqual(result,{state:'KNOWN',providers:['recraft']});
 assert.doesNotMatch(JSON.stringify(result),/usd|units|calls|0.1|balance|authorization/);
});

test('production observer never treats an unscoped catalog as a selected plan or a financial failure',()=>{
 const catalog=observation(['anthropic','openai','pexels','elevenlabs','recraft','flux','heygen']);
 for(const product of ['youtube','reels','audio-podcast','video-podcast'] as const){
  assert.deepEqual(productionProviderObservation(product,catalog),{state:'UNKNOWN',reason:'PRODUCTION_PLAN_UNVERIFIED'});
  assert.deepEqual(productionProviderObservation(product,{version:'resource-sentinel-readiness/1',products:{[product]:{ready:true}}}),{state:'UNKNOWN',reason:'PRODUCTION_PLAN_UNVERIFIED'});
 }
 const pinned=[demand('recraft')];
 assert.equal(productionProviderObservation('youtube',observation(['recraft']),pinned).state,'READY');
 assert.equal(productionProviderObservation('youtube',observation(['flux']),pinned).state,'BLOCKED','another wallet cannot satisfy the pinned image provider');
 assert.equal(productionProviderObservation('youtube',catalog,[]).state,'UNKNOWN');
});
