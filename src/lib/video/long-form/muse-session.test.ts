import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { runMuseSession, type MuseAdmission, type MuseTransport } from './muse-session';
const setup = () => {
  const trace:string[]=[]; let n=0; let cost=0;
  const admission:MuseAdmission={
    reserveWholePilot:async x=>{trace.push('whole');return {id:x.id,ceilingCents:x.ceilingCents}},
    reserveCall:async x=>{trace.push('reserve:'+x.operationId)},
    recordSubmission:async (_x,id)=>{trace.push('record:'+id)},
    settle:async()=>{trace.push('settle')},
    finish:async()=>{trace.push('finish')},
    hold:async()=>{trace.push('hold')},
  };
  const transport:MuseTransport={
    estimateExact:async(_e,p)=>{cost=p.duration?80:1;return cost},
    submitOnce:async()=>{trace.push('submit');return {requestId:'request-'+(++n)}},
    collect:async(_e,id)=>({requestId:id,assetUrl:'https://example.test/asset/'+id,sha256:createHash('sha256').update(id).digest('hex'),actualCents:cost}),
  };
  return {trace,admission,transport};
};
test('whole pilot and every call reserved before submission; six scenes, 60 seconds, reconciles $4.86',async()=>{
  const s=setup();const r=await runMuseSession(s.admission,s.transport,async()=>true,async()=>{});
  assert.equal(r.spentCents,486);assert.equal(r.receipts.length,12);assert.equal(s.trace.filter(x=>x==='submit').length,12);
  assert.equal(s.trace[0],'whole');assert.equal(s.trace.at(-1),'finish');
  s.trace.forEach((e,i)=>{if(e==='submit')assert.ok(s.trace[i-1].startsWith('reserve:'))});
});
test('no provider call if shared or isolated wallet admission is refused',async()=>{
  const s=setup();s.admission.reserveWholePilot=async()=>{throw new Error('NO_ATOMIC_ACCOUNT_ADMISSION')};
  await assert.rejects(runMuseSession(s.admission,s.transport,async()=>true,async()=>{}),/NO_ATOMIC/);
  assert.equal(s.trace.includes('submit'),false);
});
test('reference refusal blocks video and holds session, no substitute paid repair',async()=>{
  const s=setup(); await assert.rejects(runMuseSession(s.admission,s.transport,async()=>false,async()=>{}),/REFERENCE_REVIEW/);
  assert.equal(s.trace.filter(x=>x==='submit').length,1);assert.equal(s.trace.at(-1),'hold');
});
test('unknown charge/timeout stops future calls; no automatic retry',async()=>{
  const s=setup();s.transport.collect=async()=>{throw new Error('BILLING_UNCERTAIN')};
  await assert.rejects(runMuseSession(s.admission,s.transport,async()=>true,async()=>{}),/BILLING/);
  assert.equal(s.trace.filter(x=>x==='submit').length,1);assert.equal(s.trace.at(-1),'hold');
});
test('price increase cannot exceed total authorization',async()=>{
  const s=setup(); s.transport.estimateExact=async()=>900;
  await assert.rejects(runMuseSession(s.admission,s.transport,async()=>true,async()=>{}),/BUDGET_EXHAUSTED/);
  assert.equal(s.trace.includes('submit'),false);
});
