import assert from 'node:assert/strict';
import test from 'node:test';
import { dispatchAqlTick, slotStart } from './cron-dispatch';
const now=new Date('2026-11-28T21:24:10Z');
const env={AQL_CRON_ENABLED:'true',AQL_DISPATCH_TOKEN:'offline-legacy-token',AQL_DISPATCH_REPO:'o/r'};
// Original negative scenarios remain; every legacy entrypoint is now a tombstone.
const cases:[string,Record<string,string|undefined>,unknown[]][]=[
 ['disabled by default',{...env,AQL_CRON_ENABLED:undefined},[]],['configured legacy tick',env,[]],
 ['same-slot duplicate',env,[{event:'repository_dispatch',created_at:'2026-11-28T21:23:05Z'}]],
 ['previous-slot run',env,[{event:'repository_dispatch',created_at:'2026-11-28T20:53:05Z'}]],
 ['active loop run',env,[{event:'deployment_status',status:'in_progress'}]],['HTTP error',env,[{status:403}]],
 ['daily hard cap',env,Array.from({length:48},()=>({event:'repository_dispatch'}))],
 ['lower daily cap',{...env,AQL_CRON_MAX_PER_DAY:'2'},[]],['zero daily cap',{...env,AQL_CRON_MAX_PER_DAY:'0'},[]],
 ['invalid daily cap',{...env,AQL_CRON_MAX_PER_DAY:'bad'},[]],['cannot raise daily cap',{...env,AQL_CRON_MAX_PER_DAY:'9999'},[]],
 ['PR or push CI',env,[{event:'pull_request'},{event:'push'}]],['unknown run event',env,[{}]],
 ['truncated active page',env,[{total_count:101,workflow_runs:[]}]],['malformed active page',env,[{total_count:0}]],
];
test('historical slot helper remains unchanged',()=>assert.equal(slotStart(now).toISOString(),'2026-11-28T21:00:00.000Z'));
for(const[name,oldEnv,oldResponse]of cases)test(`retired clock: ${name} makes no GET or POST`,async()=>{
 let calls=0;const fetch=async()=>{calls++;return{status:204,json:async()=>oldResponse};};
 const result=await dispatchAqlTick({env:oldEnv,now,fetch});assert.deepEqual(result,{outcome:'RETIRED'});
 assert.equal(calls,0);assert.ok(!JSON.stringify(result).includes('offline-legacy-token'));
});
