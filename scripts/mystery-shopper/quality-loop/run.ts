import { createHash } from 'node:crypto';
import { mkdir, writeFile, appendFile } from 'node:fs/promises';
import path from 'node:path';
import { GitHubQueueStore, update } from '../../../src/lib/mystery-shopper/quality-loop/github-store';
import { claimCycle, finishCycle, event, PRODUCTS, type Cycle } from '../../../src/lib/mystery-shopper/quality-loop/model';
import { completedReplayOutcome } from '../../../src/lib/mystery-shopper/quality-loop/replay-outcome';
import { certificationMarkdown, certificationReport } from '../../../src/lib/mystery-shopper/quality-loop/certification';
import { observe } from './browser';
import { priorOperatorCyclesToday } from '../../../src/lib/mystery-shopper/quality-loop/media-budget';
import { reserveFullTransfer, certificateFor, rememberCertificate } from '../../../src/lib/mystery-shopper/quality-loop/full-media-budget';
import { readFile } from 'node:fs/promises';
import type { CompleteMediaControl } from './full-media';
import { readRunIdentity, replayIdentity, assertAutomaticDailyCap } from '../../../src/lib/mystery-shopper/quality-loop/native-scheduler';
import { classifyMediaCheckDetail, evaluateConsecutiveMediaWindows } from '../../../src/lib/mystery-shopper/quality-loop/media-window-gate';
import { evaluateExecutionAdmission, evaluateInfrastructureReadiness } from '../../../src/lib/mystery-shopper/quality-loop/readiness-contract';

async function main(){
 const e=process.env,repo=e.GITHUB_REPOSITORY||'hanzmo16-png/Atomivid';
 if(!e.GITHUB_TOKEN)throw new Error('GITHUB_TOKEN_MISSING');
 const store=new GitHubQueueStore(repo,e.GITHUB_TOKEN);
 const startedAt=new Date().toISOString();
 const kind=e.AQL_TRIGGER;
 if(!['schedule','deployment_status','workflow_dispatch'].includes(kind||''))throw new Error('INVALID_TRIGGER');
 if(e.MYSTERY_SHOPPER_AUTO!=='1')throw new Error('MYSTERY_SHOPPER_AUTO_DISABLED');
 if(e.AQL_PUBLIC_REPO!=='true'||e.RUNNER_OS!=='Linux')throw new Error('ZERO_COST_ACTIONS_CAPACITY_UNVERIFIED');
 if(!/^[a-f0-9]{40}$/.test(e.GITHUB_SHA||''))throw new Error('RUNNER_SHA_MISSING');
 // Trust only the actual event/ownership/created_at returned for this exact Actions run.
 // An aql-tick payload is retired, never normalized into a native schedule.
 const identity=await readRunIdentity(e);
 let id=identity.id;
 const out=e.MS_OUT_DIR||path.join(process.cwd(),'.quality-loop-out');await mkdir(out,{recursive:true});
 let token:string;
 // Preserve the same read that rejected the claim: a later GET could replace a negative history.
 let completedCycles:unknown;
 const recordIdentity=async()=>{
  await writeFile(path.join(out,'identity.json'),JSON.stringify({id,provenance:identity.provenance}));
  if(e.GITHUB_ENV)await appendFile(e.GITHUB_ENV,`AQL_VERIFIED_CYCLE_ID=${id}\nAQL_VERIFIED_RUN_ID=${identity.provenance.runId}\nAQL_VERIFIED_SOURCE_EVENT=${identity.provenance.event}\nAQL_VERIFIED_RUN_CREATED_AT=${identity.provenance.createdAt}\n`);
 };
 try{token=await update(store,q=>{
  completedCycles=q.cycles;
  if(!q.enabled)throw new Error('STOPPED');
  id=replayIdentity(q.cycles,identity);
  if(identity.trigger==='schedule'&&!q.cycles.some(c=>c.id===id))assertAutomaticDailyCap(q.cycles,startedAt,e.AQL_CRON_MAX_PER_DAY);
  return claimCycle(q,id,startedAt);
 });}

 catch(err){
  await recordIdentity();
  const reason=err instanceof Error?err.message:'';
  if(reason==='ALREADY_COMPLETED'){
   const originalOutcome=completedReplayOutcome(completedCycles,id,identity.trigger,startedAt);
   await writeFile(path.join(out,'skipped.json'),JSON.stringify({id,state:reason,validation:'NO_REVALIDATION',originalOutcome,spendUsd:0}));
   console.log(`ALREADY_COMPLETED: NO_REVALIDATION; original cycle exit ${originalOutcome.exitCode}`);
   process.exitCode=originalOutcome.exitCode;return;
  }
  if(['LEASE_HELD','STOPPED'].includes(reason)){await writeFile(path.join(out,'skipped.json'),JSON.stringify({id,state:reason,spendUsd:0}));console.log(reason);return;}
  throw err;
 }
 await recordIdentity();
 const stopped=async()=>{const q=(await store.read()).state;return !q.enabled||q.lease?.token!==token;};
 let cycle:Cycle;
 const input={id,trigger:identity.trigger,runnerSha:e.GITHUB_SHA!,url:`https://github.com/${repo}/actions/runs/${e.GITHUB_RUN_ID}`,provenance:identity.provenance};
 // Operator media allowance is counted from the same persisted history read by the claim (excludes this cycle).
 let usageSnapshot:unknown=null;
 try{usageSnapshot=JSON.parse(await readFile(path.join(process.cwd(),'docs/budget/supabase-usage-snapshot.json'),'utf8'));}catch{/* missing admits no payload */}
 const mediaRun={trigger:identity.trigger,cycleId:id,priorOperatorCyclesToday:priorOperatorCyclesToday(completedCycles,new Date())};
 const completeMedia:CompleteMediaControl={
  lookup:async objectId=>certificateFor((await store.read()).state,objectId,new Date()),
  reserve:async(objectId,bytes)=>{await update(store,q=>reserveFullTransfer(q,token,usageSnapshot,mediaRun,objectId,bytes,new Date()));},
  remember:async certificate=>{await update(store,q=>rememberCertificate(q,token,id,certificate,new Date()));}
 };
 try {cycle=await observe(e,input,stopped,{priorOperatorCyclesToday:mediaRun.priorOperatorCyclesToday,completeMedia});}
 catch {cycle={...input,scope:'authenticated-readonly',startedAt,finishedAt:new Date().toISOString(),sha:null,authenticated:false,sentinel:'BLOCKED',spendUsd:0,checks:PRODUCTS.map(product=>({id:'runner',product,state:'BLOCKED',severity:'P1',owner:'codex',module:'runner',detail:'Runner interrupted or observation unavailable; raw authenticated error omitted'}))};}
 cycle.provenance=identity.provenance;
 // Readback inside CAS preserves a concurrent emergency stop and fences an expired worker.
 await update(store,q=>finishCycle(q,cycle,token));
 const final=(await store.read()).state;
 const mediaWindowGate=evaluateConsecutiveMediaWindows(final.cycles,cycle.sha);
 const mediaStatuses=cycle.checks
  .filter(c=>['download-sample','playback-sample','full-file-integrity'].includes(c.id))
  .map(c=>({product:c.product,id:c.id,state:c.state,status:classifyMediaCheckDetail(c.state,c.detail)}));
 const readinessContracts=PRODUCTS.map(product=>{
  const infra=evaluateInfrastructureReadiness(product,[]);
  const admission=evaluateExecutionAdmission({
   product,
   infrastructure:infra,
   userVerified:cycle.authenticated,
   ownershipVerified:false,
   entitlementVerified:false,
   creditsAvailable:null,
   creditsRequired:0,
   balanceSufficient:null,
   budgetWithinCap:null,
   providerPinned:false,
   modelPinnedAndActive:false,
   reservationAcquired:false,
   idempotencyUnique:false,
   concurrencyWithinLimit:false,
   retryPolicySafe:false,
   doubleChargeProtected:false,
   transactionConsistent:false,
   atomicAdmissionCommitted:false,
   dependenciesVerified:false,
  });
  return {product,infrastructure:infra,executionAdmission:admission};
 });
 await writeFile(path.join(out,'cycle.json'),JSON.stringify(cycle,null,2));
 await writeFile(path.join(out,'certification.json'),JSON.stringify({
  cycleId:cycle.id,
  sha:cycle.sha,
  products:certificationReport(cycle,cycle.finishedAt),
  mediaWindowGate,
  mediaStatuses,
  readinessContracts,
 },null,2));
 const failures=cycle.checks.filter(c=>c.state==='FAIL'),blocks=cycle.checks.filter(c=>c.state==='BLOCKED');
 const signature=createHash('sha256').update(JSON.stringify(cycle.checks.filter(c=>c.state==='FAIL'||c.state==='BLOCKED').map(c=>[c.product,c.id,c.state,c.severity]))).digest('hex');
 if((failures.length||blocks.length)&&final.lastAlert!==signature){
  const r=await fetch(`https://api.github.com/repos/${repo}/issues/320/comments`,{method:'POST',headers:{authorization:`Bearer ${e.GITHUB_TOKEN}`,'content-type':'application/json'},body:JSON.stringify({body:`Quality Loop ${id}: ${failures.length} FAIL, ${blocks.length} BLOCKED. SHA evaluado: ${cycle.sha||'NO VERIFICADO'}. Responsables y reclamos en cola persistente; no se activó sesión externa. ${cycle.url}`}),signal:AbortSignal.timeout(15000)});
  if(!r.ok)throw new Error(`ALERT_HTTP_${r.status}`);
  await update(store,q=>{q.lastAlert=signature;});
 }
 if(!failures.length&&!blocks.length)await update(store,q=>{q.lastAlert=null;});
 if(e.GITHUB_STEP_SUMMARY)await writeFile(e.GITHUB_STEP_SUMMARY,`### AUTONOMOUS QUALITY LOOP\n\n${id} · SHA ${cycle.sha||'NO VERIFICADO'} · USD 0 de proveedores\n\nPASS ${cycle.checks.filter(c=>c.state==='PASS').length} / FAIL ${failures.length} / BLOCKED ${blocks.length}\n\nAuthenticated: ${cycle.authenticated}; Sentinel: ${cycle.sentinel}.\nVentanas elegibles consecutivas: ${mediaWindowGate.consecutiveEligiblePassed}/2 (certified=${mediaWindowGate.certified}${mediaWindowGate.invalidatedReason?`, reason=${mediaWindowGate.invalidatedReason}`:''}).\nAdmisión Nivel B en solo lectura: DENIED (fail-closed).\n`,{flag:'a'});
 if(e.GITHUB_STEP_SUMMARY)await writeFile(e.GITHUB_STEP_SUMMARY,certificationMarkdown(cycle,cycle.finishedAt),{flag:'a'});
 if(failures.length||blocks.length||!cycle.authenticated||(cycle.sha!==null&&cycle.sha!==cycle.runnerSha))process.exitCode=1;
 event(final,new Date().toISOString(),'Summary emitted');
}
main().catch((e)=>{const message=e instanceof Error&&/^[A-Z_0-9]+$/.test(e.message)?e.message:'RUNNER_UNAVAILABLE';console.error(`Quality loop blocked: ${message}; credentials/HTTP bodies omitted`);process.exitCode=1;});
