import test from 'node:test';
import assert from 'node:assert/strict';
import { MUSE_PILOT, musePilotQuote, evaluateMuseReceipts, type MuseSceneReceipt } from './muse-pilot';
const receipts=():MuseSceneReceipt[]=>MUSE_PILOT.scenes.map((s,i)=>({sceneId:s.id,outputSha256:String(i+1).repeat(64),actualCents:81,usableSeconds:s.seconds,score:90,criticalFailure:false}));
test('pilot estimates $4.86 within proposed $10.00, never authorizes or executes',()=>{
 const q=musePilotQuote(); assert.equal(q.providerCents,486);assert.equal(q.remainingCents,514);assert.equal(q.authorized,false);assert.equal(q.liveExecutable,false);assert.equal(MUSE_PILOT.account,'fal');assert.equal(MUSE_PILOT.retries,0);
});
test('missing, duplicate or invalid receipts do not establish cost or quality',()=>{
 for(const r of [receipts().slice(1), receipts().map(x=>({...x,outputSha256:'a'.repeat(64)})),receipts().map(x=>({...x,actualCents:NaN}))])assert.equal(evaluateMuseReceipts(r).state,'BLOCKED');
});
test('quality failure includes rejected costs in cost per usable second and cannot promote',()=>{
 const r=receipts();r[0].criticalFailure=true;const e=evaluateMuseReceipts(r);assert.equal(e.state,'FAIL');assert.equal(e.centsPerUsableSecond,9.72);assert.equal(e.promotion,false);
});
test('over-budget failure; valid result only allows baseline comparison, never promotion',()=>{
 const valid=evaluateMuseReceipts(receipts());assert.equal(valid.state,'READY_FOR_BASELINE_COMPARISON');assert.equal(valid.centsPerUsableSecond,8.1);assert.equal(valid.promotion,false);
 const r=receipts();r[0].actualCents=1000;assert.equal(evaluateMuseReceipts(r).state,'FAIL');
});
