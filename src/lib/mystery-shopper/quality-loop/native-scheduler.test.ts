import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { AQL_REPOSITORY, AQL_WORKFLOW_PATH, nativeSlot, identityFromGitHubRun, readRunIdentity, replayIdentity, assertAutomaticDailyCap, isVerifiedNativeCycle } from './native-scheduler';
import { initialQueue, claimCycle, finishCycle, type Cycle } from './model';
import { mirrorReport } from './mirror-source';
const SHA='a'.repeat(40), AT='2026-12-02T14:24:10.000Z', BRANCH='claude/atomivid-mvp-setup-0079jv';
const env={GITHUB_REPOSITORY:AQL_REPOSITORY,GITHUB_RUN_ID:'7001',GITHUB_RUN_ATTEMPT:'1',GITHUB_SHA:SHA,GITHUB_REF:`refs/heads/${BRANCH}`,AQL_DEFAULT_BRANCH:BRANCH,AQL_TRIGGER:'schedule',GITHUB_EVENT_NAME:'schedule',GITHUB_TOKEN:'offline-not-a-live-token'};
const metadata=()=>({id:7001,event:'schedule',head_sha:SHA,path:AQL_WORKFLOW_PATH,head_branch:BRANCH,run_attempt:1,created_at:'2026-12-02T14:23:55Z',repository:{full_name:AQL_REPOSITORY,private:false},head_repository:{full_name:AQL_REPOSITORY},html_url:`https://github.com/${AQL_REPOSITORY}/actions/runs/7001`});
const identity=()=>identityFromGitHubRun(env,metadata(),Date.parse(AT));
const cycle=():Cycle=>({id:identity().id,trigger:'schedule',provenance:identity().provenance,scope:'authenticated-readonly',startedAt:AT,finishedAt:AT,sha:SHA,runnerSha:SHA,url:metadata().html_url,authenticated:true,sentinel:'BLOCKED',spendUsd:0,checks:[{id:'capacity',product:'reels',state:'BLOCKED',severity:'P1',owner:'codex',module:'fixture',detail:'Synthetic fixture'}]});

test('one native authority selects actual schedule, rejects retired dispatch and preserves Supply cron',()=>{
 const workflow=readFileSync('.github/workflows/mystery-shopper.yml','utf8');
 assert.match(workflow,/on:\s*[\s\S]*?schedule:\s*\n\s*- cron: "23,53 \* \* \* \*"/);
 assert.match(workflow,/types:\s*\[mystery-shopper-run\]/); assert.doesNotMatch(workflow.split('\n').filter(l=>!l.trim().startsWith('#')).join('\n'),/aql-tick|AQL_DISPATCH_SLOT|AQL_DISPATCH_ACTION/);
 assert.match(workflow,/github\.event_name == 'schedule'/);assert.match(workflow,/actions: read/);
 const config=JSON.parse(readFileSync('vercel.json','utf8'));assert.ok(!config.crons.some((c:{path:string})=>c.path==='/api/cron/aql'));assert.ok(config.crons.some((c:{path:string;schedule:string})=>c.path==='/api/cron/supply'&&c.schedule==='*/5 * * * *'));
});
test('native identity uses verified created_at with23-minute offset, never start time or payload slot',()=>{
 assert.equal(identity().id,'cron-2026-12-02T14:00:00.000Z');
 assert.equal(identityFromGitHubRun({...env,AQL_DISPATCH_SLOT:'1970-01-01T00:00:00.000Z'},metadata(),Date.parse('2026-12-03T00:00:00Z')).id,identity().id);
 assert.equal(nativeSlot('2026-12-02T14:53:55Z'),'2026-12-02T14:30:00.000Z');
 assert.equal(nativeSlot('2026-12-02T00:22:59Z'),'2026-12-01T23:30:00.000Z');
});
for(const [name,patch] of Object.entries({event:{event:'repository_dispatch'},owner:{repository:{full_name:'another/Atomivid',private:false}},fork:{head_repository:{full_name:'attacker/Atomivid'}},private:{repository:{full_name:AQL_REPOSITORY,private:true}},id:{id:7002},sha:{head_sha:'b'.repeat(40)},path:{path:'.github/workflows/other.yml'},branch:{head_branch:'another'},attempt:{run_attempt:2},future:{created_at:'2099-01-01T00:00:00Z'},invalidDate:{created_at:'2026-02-30T14:23:55Z'},url:{html_url:'https://github.com/another/repo/actions/runs/7001'}}))
 test(`unverified ${name} metadata fails closed`,()=>assert.throws(()=>identityFromGitHubRun(env,{...metadata(),...patch},Date.parse(AT)),/SCHEDULER_/));
test('retired dispatch cannot forge native provenance or perform even a metadata GET',async()=>{
 let calls=0;const request=async()=>{calls++;throw Error('not allowed');};
 await assert.rejects(readRunIdentity({...env,AQL_TRIGGER:'repository_dispatch',AQL_DISPATCH_ACTION:'aql-tick'},request),/SCHEDULER_EVENT_NOT_ALLOWED/);assert.equal(calls,0);
});
test('official metadata GET is pinned to exact run and repository; no provider or configurable endpoint',async()=>{
 const calls:string[]=[];const result=await readRunIdentity(env,async(input,init)=>{calls.push(String(input));assert.equal(init?.cache,'no-store');return Response.json(metadata());},()=>Date.parse(AT));
 assert.deepEqual(calls,[`https://api.github.com/repos/${AQL_REPOSITORY}/actions/runs/7001`]);assert.equal(result.provenance.event,'schedule');
 await assert.rejects(readRunIdentity(env,async()=>Response.json({}, {status:403})),/SCHEDULER_RUN_METADATA_UNAVAILABLE/);
});
test('legacy external slot and new native clock share one CAS identity without rewriting history',()=>{
 const q=initialQueue(AT),old={...cycle(),provenance:undefined};q.cycles=[old];const before=JSON.stringify(q);
 assert.throws(()=>claimCycle(q,identity().id,AT),/ALREADY_COMPLETED/);assert.equal(JSON.stringify(q),before);
 assert.equal(replayIdentity([{...old,id:'schedule-7001'}],identity()),'schedule-7001');
});
test('48 automatic cycles per rolling day are a hard bound; replay does not acquire another allowance',()=>{
 const c=cycle(),full=Array.from({length:48},(_,i)=>({...c,id:`cron-${i}`,startedAt:new Date(Date.parse(AT)-i*30*60000).toISOString()}));
 assert.throws(()=>assertAutomaticDailyCap(full,AT),/SCHEDULER_DAILY_CAP/);assert.doesNotThrow(()=>assertAutomaticDailyCap(full.slice(0,47),AT));
 assert.throws(()=>assertAutomaticDailyCap([{...c,startedAt:'bad'}],AT),/SCHEDULER_HISTORY_UNVERIFIED/);
 assert.throws(()=>assertAutomaticDailyCap(Array.from({length:96},()=>({...c,trigger:'workflow_dispatch'})),AT),/SCHEDULER_HISTORY_UNVERIFIED/);
});
test('verified provenance persists through existing stop/fence/cycle journal and privacy whitelist',()=>{
 const q=initialQueue(AT),c=cycle(),token=claimCycle(q,c.id,AT);finishCycle(q,c,token);
 assert.equal(isVerifiedNativeCycle(q.cycles[0]),true);assert.equal(isVerifiedNativeCycle({...c,scope:'fixture'}),false);assert.equal(isVerifiedNativeCycle({...c,provenance:undefined}),false);
 const dto=JSON.parse(mirrorReport(q,SHA,AT));assert.deepEqual(dto.cycles[0].provenance,c.provenance);
 const stopped=initialQueue(AT);stopped.enabled=false;assert.throws(()=>claimCycle(stopped,c.id,AT),/STOPPED/);
 const bad=initialQueue(AT),badToken=claimCycle(bad,c.id,AT);assert.throws(()=>finishCycle(bad,{...c,provenance:{...c.provenance!,event:'workflow_dispatch'}},badToken),/INVALID_CYCLE_PROVENANCE/);
});

test('mirror provenance is an explicit public-metadata whitelist, never an arbitrary control envelope',()=>{
 const q=initialQueue(AT),c=cycle();Object.assign(c.provenance!,{unexpected:{token:'offline-secret-never-export'}});q.cycles=[c];
 const text=mirrorReport(q,SHA,AT);assert.ok(!text.includes('offline-secret-never-export'));assert.ok(!text.includes('unexpected'));
 c.provenance!.runId='invalid-identity';assert.throws(()=>mirrorReport(q,SHA,AT),/MIRROR_EXPORT_INVALID/);
});

test('daily cap preserves configured lower limits and zero, never raises48; malformed caps fail closed',()=>{
 assert.throws(()=>assertAutomaticDailyCap([],AT,'0'),/SCHEDULER_DAILY_CAP/);
 const c=cycle();assert.throws(()=>assertAutomaticDailyCap([c],AT,'1'),/SCHEDULER_DAILY_CAP/);
 assert.doesNotThrow(()=>assertAutomaticDailyCap([c],AT,'2'));
 const full=Array.from({length:48},(_,i)=>({...c,id:`fixture-${i}`}));
 assert.throws(()=>assertAutomaticDailyCap(full,AT,'9999'),/SCHEDULER_DAILY_CAP/);
 assert.doesNotThrow(()=>assertAutomaticDailyCap(full.slice(0,47),AT,'9999'));
 for(const raw of ['bad','-1','1.5','NaN','',' ','9999999999999999999999999']) assert.throws(()=>assertAutomaticDailyCap([],AT,raw),/SCHEDULER_CAP_UNVERIFIED/);
});
