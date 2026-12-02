/** Synthetic transport tests of the REAL runner. Never native execution certification. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { initialQueue, type Cycle, type Queue } from './model';
const REPO='hanzmo16-png/Atomivid',SHA='a'.repeat(40),BRANCH='claude/atomivid-mvp-setup-0079jv';
const CREATED='2026-12-02T14:23:55Z',SLOT='cron-2026-12-02T14:00:00.000Z',AT='2026-12-02T14:24:00.000Z';
const metadata=()=>({id:7001,event:'schedule',head_sha:SHA,path:'.github/workflows/mystery-shopper.yml',head_branch:BRANCH,run_attempt:1,created_at:CREATED,repository:{full_name:REPO,private:false},head_repository:{full_name:REPO},html_url:`https://github.com/${REPO}/actions/runs/7001`});
const cycle=():Cycle=>({id:SLOT,trigger:'schedule',scope:'authenticated-readonly',startedAt:AT,finishedAt:AT,sha:SHA,runnerSha:SHA,url:`https://github.com/${REPO}/actions/runs/6001`,authenticated:true,sentinel:'BLOCKED',spendUsd:0,checks:[{id:'capacity',product:'reels',state:'BLOCKED',severity:'P1',owner:'codex',module:'fixture',detail:'Synthetic offline history'}]});
const preload=`
import{readFileSync,appendFileSync}from'node:fs';
import cp from'node:child_process';import{syncBuiltinESMExports}from'node:module';
const f=JSON.parse(readFileSync(process.env.TEST_INPUT,'utf8'));
const trace=o=>appendFileSync(process.env.TEST_TRACE,JSON.stringify(o)+'\\n');
for(const n of['spawn','spawnSync','exec','execSync','execFile','execFileSync','fork'])cp[n]=()=>{trace({forbidden:'SPAWN'});throw Error('OFFLINE_SPAWN_FORBIDDEN');};syncBuiltinESMExports();
globalThis.fetch=async(input,init={})=>{
 const u=String(input),m=init.method||'GET';
 const kind=u==='https://api.github.com/repos/hanzmo16-png/Atomivid/actions/runs/7001'?'METADATA':u==='https://api.github.com/repos/hanzmo16-png/Atomivid/contents/state.json?ref=automation/quality-loop-state'?'QUEUE':'FORBIDDEN';
 trace({method:m,kind});if(m!=='GET'||kind==='FORBIDDEN')throw Error('OFFLINE_FETCH_FORBIDDEN');
 return Response.json(kind==='METADATA'?f.metadata:{sha:'f'.repeat(40),content:Buffer.from(JSON.stringify(f.queue)).toString('base64')});
};
`;
async function run(queue:Queue,patch:Record<string,unknown>={},cap?:string){
 const dir=await mkdtemp(path.join(tmpdir(),'aql-native-real-runner-'));
 try{
  const input=path.join(dir,'fixture.json'),trace=path.join(dir,'trace'),out=path.join(dir,'out'),loader=path.join(dir,'loader.mjs');
  const original=JSON.stringify({queue,metadata:{...metadata(),...patch}});await writeFile(input,original);await writeFile(loader,preload);
  const result=spawnSync(process.execPath,['--import',loader,'--import','tsx',path.join(process.cwd(),'scripts/mystery-shopper/quality-loop/run.ts')],{cwd:process.cwd(),encoding:'utf8',timeout:20000,maxBuffer:1024*1024,env:{PATH:process.env.PATH,NODE_ENV:'test',GITHUB_TOKEN:'offline-fixture-not-a-credential',GITHUB_REPOSITORY:REPO,GITHUB_SHA:SHA,GITHUB_RUN_ID:'7001',GITHUB_RUN_ATTEMPT:'1',GITHUB_EVENT_NAME:'schedule',GITHUB_REF:`refs/heads/${BRANCH}`,AQL_TRIGGER:'schedule',AQL_DEFAULT_BRANCH:BRANCH,AQL_CRON_MAX_PER_DAY:cap,RUNNER_OS:'Linux',AQL_PUBLIC_REPO:'true',MYSTERY_SHOPPER_AUTO:'1',MS_OUT_DIR:out,TEST_INPUT:input,TEST_TRACE:trace}});
  assert.equal(result.error,undefined);assert.equal(result.signal,null);assert.equal(await readFile(input,'utf8'),original);
  const calls=(await readFile(trace,'utf8')).trim().split('\n').map(l=>JSON.parse(l));assert.ok(calls.every(c=>c.method==='GET'&&['METADATA','QUEUE'].includes(c.kind)));
  let files:string[]=[];try{files=await readdir(out);}catch{/* failed identity precedes output creation */}
  assert.ok(!files.includes('cycle.json'),'no fixture becomes a new real completion');
  const skipped=files.includes('skipped.json')?JSON.parse(await readFile(path.join(out,'skipped.json'),'utf8')):null;
  const identity=files.includes('identity.json')?JSON.parse(await readFile(path.join(out,'identity.json'),'utf8')):null;
  return{...result,calls,skipped,identity};
 }finally{await rm(dir,{recursive:true,force:true});}
}
for(const legacyId of [SLOT,'schedule-7001'])test(`real runner: native replay of ${legacyId} preserves original negative result without a second completion`,async()=>{
 const q=initialQueue(AT);q.cycles=[{...cycle(),id:legacyId}];const r=await run(q);
 assert.equal(r.status,1);assert.equal(r.skipped.id,legacyId);assert.equal(r.skipped.validation,'NO_REVALIDATION');assert.equal(r.skipped.originalOutcome.counts.BLOCKED,1);
 assert.equal(r.identity.provenance.event,'schedule');assert.equal(r.identity.provenance.createdAt,'2026-12-02T14:23:55.000Z');assert.match(r.stdout,/ALREADY_COMPLETED: NO_REVALIDATION/);
});
test('real runner: verified schedule cannot bypass STOP or mutate its history',async()=>{
 const q=initialQueue(AT);q.enabled=false;const r=await run(q);assert.equal(r.status,0);assert.equal(r.skipped.state,'STOPPED');assert.match(r.stdout,/STOPPED/);
});
test('real runner: 48 automatic completions in rolling day refuse before claim/browser/queue write',async()=>{
 const now=Date.now(),q=initialQueue(new Date(now).toISOString());q.cycles=Array.from({length:48},(_,i)=>({...cycle(),id:`cron-fixture-${i}`,startedAt:new Date(now-i*25*60000).toISOString()}));
 const r=await run(q);assert.equal(r.status,1);assert.match(r.stderr,/SCHEDULER_DAILY_CAP/);assert.equal(r.skipped,null);assert.equal(r.calls.filter(c=>c.kind==='QUEUE').length,1);
});
for(const [name,patch]of Object.entries({spoofedTransport:{event:'repository_dispatch'},foreignOwner:{repository:{full_name:'foreign/repo',private:false}},futureTimestamp:{created_at:'2099-12-02T14:23:55Z'},wrongWorkflow:{path:'.github/workflows/other.yml'}}))test(`real runner: ${name} refuses before touching the queue`,async()=>{
 const r=await run(initialQueue(AT),patch);assert.equal(r.status,1);assert.match(r.stderr,/SCHEDULER_/);assert.equal(r.calls.filter(c=>c.kind==='QUEUE').length,0);assert.equal(r.identity,null);
});

test('real runner honors zero cap for new cycles but replays retain original negative result',async()=>{
 const q=initialQueue(AT),stopped=await run(q,{},'0');assert.equal(stopped.status,1);assert.match(stopped.stderr,/SCHEDULER_DAILY_CAP/);
 q.cycles=[cycle()];const replay=await run(q,{},'0');assert.equal(replay.status,1);assert.equal(replay.skipped.validation,'NO_REVALIDATION');assert.equal(replay.skipped.originalOutcome.counts.BLOCKED,1);
 const malformed=await run(initialQueue(AT),{},'invalid');assert.equal(malformed.status,1);assert.match(malformed.stderr,/SCHEDULER_CAP_UNVERIFIED/);
});
