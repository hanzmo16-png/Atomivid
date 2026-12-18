import test from 'node:test';
import assert from 'node:assert/strict';
import { initialQueue, type Queue, type Check } from '../mystery-shopper/quality-loop/model';
import { aqlSentinelBlock } from './aql-sentinel-gate';
import { correctorProvider } from './sentinel-report';
import { initialLedger, PROPOSED_BUDGET } from './cost-guard';
const AT='2026-12-18T15:10:00Z', SHA='a'.repeat(40), ID='defect';
const check=(id:string,product:Check['product'],state:Check['state']): Check=>({id,product,state,severity:'P1',owner:'codex',module:'delivery',detail:''});
function queue():Queue {
  const q=initialQueue(AT);
  q.cycles.push({id:'proof',trigger:'schedule',scope:'authenticated-readonly',startedAt:AT,finishedAt:AT,sha:SHA,runnerSha:SHA,url:'https://github.com/hanzmo16-png/Atomivid/actions/runs/2',authenticated:true,sentinel:'READ',spendUsd:0,checks:[...['qa-auth','deployed-sha','deployment-sha-stability'].map(id=>check(id,'account-nav','PASS')),check('playback-sample','youtube','FAIL'),check('provider-readiness','youtube','PASS')]});
  q.defects.push({id:ID,checkId:'playback-sample',checkIds:['playback-sample'],product:'youtube',severity:'P1',owner:'codex',module:'delivery',state:'DETECTED',firstSeen:AT,lastSeen:AT,occurrences:1,sha:SHA,evidence:'',claim:null,fixSha:null,closedAt:null,taskId:'task',driveId:null});return q;
}
test('fresh current defect and observed readiness allow only this precheck',()=>{const q=queue(),before=structuredClone(q);assert.equal(aqlSentinelBlock(q,ID,SHA,AT),null);assert.deepEqual(q,before);});
test('missing, stopped, stale, fixture and mixed deployment fail closed',()=>{
  assert.ok(aqlSentinelBlock(null,ID,SHA,AT));
  for(const mutate of [(q:Queue)=>q.enabled=false,(q:Queue)=>q.cycles[0].sentinel='BLOCKED',(q:Queue)=>q.cycles[0].scope='fixture',(q:Queue)=>q.cycles[0].runnerSha='b'.repeat(40),(q:Queue)=>q.cycles[0].finishedAt='2026-12-18T13:00:00Z']){const q=queue();mutate(q);assert.ok(aqlSentinelBlock(q,ID,SHA,AT));}
});
test('claimed, resolved, recurring historical and resource faults not eligible',()=>{
  for(const mutate of [(q:Queue)=>q.defects[0].state='CLAIMED',(q:Queue)=>q.defects[0].lastSeen='2026-12-18T15:00:00Z',(q:Queue)=>q.cycles[0].checks.find(c=>c.id==='playback-sample')!.state='PASS',(q:Queue)=>q.cycles[0].checks.find(c=>c.id==='provider-readiness')!.state='BLOCKED',(q:Queue)=>q.defects[0].checkIds.push('provider-readiness')]){const q=queue();mutate(q);assert.ok(aqlSentinelBlock(q,ID,SHA,AT));}
});
test('sentinel projection never invents wallet, uses Cancun day and propagates spend STOP',()=>{
  const cfg={...PROPOSED_BUDGET,authorized:true};
  const ledger=initialLedger();ledger.spendEnabled=false;
  ledger.reservations.push({id:'r',dossierId:'d',runId:'1',model:'m',mode:'metered',maxUsd:.5,at:'2026-12-18T01:00:00Z',state:'SETTLED',actualUsd:.2});
  const p=correctorProvider(cfg,ledger,{adapter:'openai',credentialConfigured:true,checkedAt:'2026-12-18T04:00:00Z'},'2026-12-18T04:01:00Z');
  assert.equal(p.free,null);assert.equal(p.balance.value,null);assert.equal(p.level,'RED');assert.equal(p.limits?.enabled,false);assert.equal(p.consumptionUsd.day,.2);
});
