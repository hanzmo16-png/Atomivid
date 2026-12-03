import test from 'node:test';
import assert from 'node:assert/strict';
import {runVideoPodcastReal,type StudioQuote} from './video-podcast-mission';
import {REQUIRED_QUOTE_STAGES} from '../../src/lib/mystery-shopper/v3/integral-campaign-quote';
import type {RealCtx} from './real-missions';
function context(real=false){
 const calls={reserve:0,settle:0,click:0,check:0,quote:0,blocked:0,uiCapText:'Autorizo generar este episodio con un cargo máximo de USD 2.00.',mutateCapOnCheck:false};
 const c={real,jobId:'qa-av-test',baseUrl:'http://localhost',out:'/tmp',runCapUsd:3,
  page:{url:()=> 'http://localhost/dashboard/podcast',getByTestId:()=>({waitFor:async()=>{}}),getByLabel:()=>({locator:()=>({innerText:async()=>calls.uiCapText}),check:async()=>{calls.check++;if(calls.mutateCapOnCheck)calls.uiCapText='Autorizo generar este episodio con un cargo máximo de USD 10.00.';}}),getByRole:()=>({click:async()=>{calls.click++;throw Error('uncertain click');}})},
  goto:async()=>({httpStatus:200}),step:async(_name:string,fn:()=>Promise<{state:string}>)=>{const result=await fn();if(result.state==='BLOCKED')calls.blocked++;return result;},
  killSwitch:()=>true,ledger:{state:async()=>({reservations:[],settlements:[]}),stopped:async()=>false,reserve:async()=>{calls.reserve++;return {ok:true,reason:'ok'};},settle:async()=>{calls.settle++;}},
  setHumanGate:()=>{calls.blocked++;},media:[],
 } as unknown as RealCtx;
 return {c,calls};
}
const quote:StudioQuote={fingerprint:'a'.repeat(64),ceilingUsd:2,durationSeconds:60,allStagesVerified:true,servedSha:'b'.repeat(40),integralQuote:{product:'video-podcast',servedSha:'b'.repeat(40),configurationSha256:'a'.repeat(64),observedAt:new Date().toISOString(),stages:REQUIRED_QUOTE_STAGES.map(stage=>({stage,provider:'synthetic-test',ceilingUsd:0.2,basis:'verified_ceiling',reference:'fixture only',retryPolicy:'reuse_or_stop'}))},lipSyncRequired:true};
test('free runner never requests quote, reserves or clicks paid controls',async()=>{
 const {c,calls}=context();c.readVideoPodcastQuote=async()=>{calls.quote++;return quote;};await runVideoPodcastReal(c);assert.equal(calls.quote,0);assert.equal(calls.reserve,0);assert.equal(calls.click,0);assert.equal(calls.check,0);assert.equal(calls.blocked,1);
});
test('real mode without integral quote remains blocked without reservation',async()=>{const {c,calls}=context(true);await runVideoPodcastReal(c);assert.equal(calls.reserve,0);assert.equal(calls.click,0);assert.equal(calls.blocked,1);});
test('invalid, partial and over-cap quotes never reserve',async()=>{
 for(const q of [{...quote,ceilingUsd:NaN},{...quote,ceilingUsd:3.01},{...quote,allStagesVerified:false},{...quote,durationSeconds:0},{...quote,fingerprint:'fake'}]){
  const {c,calls}=context(true);c.readVideoPodcastQuote=async()=>q;await runVideoPodcastReal(c);assert.equal(calls.reserve,0);assert.equal(calls.click,0);
 }
});
test('STOP and exhausted run cap stop before reserve',async()=>{
 for(const stop of [true,false]){const {c,calls}=context(true);c.readVideoPodcastQuote=async()=>quote;c.runCapUsd=stop?3:1;c.ledger!.stopped=async()=>stop;await runVideoPodcastReal(c);assert.equal(calls.reserve,0);assert.equal(calls.click,0);}
});
test('changed quote before reservation stops without paying',async()=>{
 const {c,calls}=context(true);c.readVideoPodcastQuote=async()=>++calls.quote===1?quote:{...quote,fingerprint:'b'.repeat(64)};await runVideoPodcastReal(c);assert.equal(calls.reserve,0);assert.equal(calls.click,0);
});
test('duplicate reservation never authorizes or retries a paid click',async()=>{
 const {c,calls}=context(true);c.readVideoPodcastQuote=async()=>quote;c.ledger!.reserve=async()=>{calls.reserve++;return {ok:false,reason:'duplicate'};};await runVideoPodcastReal(c);assert.equal(calls.reserve,1);assert.equal(calls.click,0);assert.equal(calls.settle,0);
});
test('uncertain click preserves reservation without settlement or retry',async()=>{
 const {c,calls}=context(true);c.readVideoPodcastQuote=async()=>quote;await runVideoPodcastReal(c);assert.equal(calls.reserve,1);assert.equal(calls.click,1);assert.equal(calls.settle,0);assert.equal(calls.blocked,1);
});

test('UI authorization cap must exactly match the frozen quote before reserving',async()=>{
 for(const label of ['Autorizo generar este episodio con un cargo máximo de USD 10.00.','Autorizo generar este episodio con un cargo máximo de USD 1.00.','unknown']){
  const {c,calls}=context(true);calls.uiCapText=label;c.readVideoPodcastQuote=async()=>quote;await runVideoPodcastReal(c);assert.equal(calls.reserve,0);assert.equal(calls.check,0);assert.equal(calls.click,0);
 }
});
test('changed UI cap after checkbox cannot reach a paid click',async()=>{
 const {c,calls}=context(true);calls.mutateCapOnCheck=true;c.readVideoPodcastQuote=async()=>quote;await runVideoPodcastReal(c);assert.equal(calls.reserve,1);assert.equal(calls.click,0);assert.equal(calls.settle,0);
});
test('expired quote during reservation cannot reach authorization or paid click',async t=>{
 let clock=Date.now();t.mock.method(Date,'now',()=>clock);
 const {c,calls}=context(true);c.readVideoPodcastQuote=async()=>quote;c.ledger!.reserve=async()=>{calls.reserve++;clock+=61000;return {ok:true,reason:'ok'};};
 await runVideoPodcastReal(c);assert.equal(calls.reserve,1);assert.equal(calls.click,0);assert.equal(calls.check,0);assert.equal(calls.settle,0);
});
test('mutable reader alias cannot replace the frozen configuration',async()=>{
 const {c,calls}=context(true);const q=structuredClone(quote);c.readVideoPodcastQuote=async()=>{if(++calls.quote>1)q.fingerprint='c'.repeat(64);return q;};await runVideoPodcastReal(c);assert.equal(calls.reserve,0);assert.equal(calls.click,0);
});
