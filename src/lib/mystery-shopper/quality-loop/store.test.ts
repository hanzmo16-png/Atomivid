import test from 'node:test';
import assert from 'node:assert/strict';
import { GitHubQueueStore, Conflict } from './github-store';
import { initialQueue } from './model';
const q=initialQueue('2026-11-26T20:00:00Z');
test('GitHub queue never converts a permission failure or corrupt state to an empty healthy queue',async()=>{
 for(const status of [401,403,500]){
  const s=new GitHubQueueStore('owner/repo','token',(async()=>new Response('{}',{status})) as typeof fetch);await assert.rejects(s.read(),new RegExp(`READ_${status}`));
 }
 const s=new GitHubQueueStore('owner/repo','token',(async()=>Response.json({sha:'rev',content:Buffer.from('{}').toString('base64')})) as typeof fetch);await assert.rejects(s.read(),/CORRUPT/);
});
test('bootstrap is an orphan branch and an existing ref is a CAS conflict',async()=>{
 const calls:{path:string,body:Record<string,unknown>}[]=[];
 const fetcher=(async(url:string,init:RequestInit)=>{const p=new URL(url).pathname;calls.push({path:p,body:JSON.parse(init.body as string)});return p.endsWith('/git/refs')?Response.json({}, {status:422}):Response.json({sha:'new-object'});}) as typeof fetch;
 await assert.rejects(new GitHubQueueStore('owner/repo','token',fetcher).write(q,null),Conflict);
 assert.deepEqual(calls.find(c=>c.path.endsWith('/git/commits'))?.body.parents,[]);
 assert.equal(calls.at(-1)?.body.ref,'refs/heads/automation/quality-loop-state');
 const tree=calls.find(c=>c.path.endsWith('/git/trees'))?.body.tree as {path:string;content:string}[];
 assert.deepEqual(JSON.parse(tree.find(f=>f.path==='vercel.json')!.content),{git:{deploymentEnabled:{'automation/quality-loop-state':false}}});
 assert.ok(tree.some(f=>f.path==='state.json'));
});
test('updates only write state branch with expected revision and do not write application data',async()=>{
 let body:Record<string,unknown>|null=null;
 const fetcher=(async(_url:string,init:RequestInit)=>{body=JSON.parse(init.body as string);return new Response('{}',{status:409});}) as typeof fetch;
 await assert.rejects(new GitHubQueueStore('owner/repo','token',fetcher).write(q,'old-revision'),Conflict);
 assert.equal((body as unknown as Record<string,unknown>).branch,'automation/quality-loop-state');assert.equal((body as unknown as Record<string,unknown>).sha,'old-revision');
 await assert.rejects(new GitHubQueueStore('owner/repo').write(q,'rev'),/NOT_CONFIGURED/);
});
test('state above GitHub inline-content limit uses raw representation and keeps CAS revision',async()=>{
 let calls=0;const fetcher=(async(_u:string,init:RequestInit)=>{calls++;if(calls===1)return Response.json({sha:'revision',size:1500000,encoding:'none',content:''});assert.equal((init.headers as Record<string,string>).accept,'application/vnd.github.raw+json');return Response.json(q);}) as typeof fetch;
 const s=await new GitHubQueueStore('owner/repo','token',fetcher).read();assert.equal(s.revision,'revision');assert.equal(s.state.version,'quality-loop/1');assert.equal(calls,2);
});

test('large queue read pins raw body to the metadata blob when the state branch advances',async()=>{
 const firstSha='a'.repeat(40), first={...q,enabled:false}, advanced={...q,enabled:true};
 const paths:string[]=[];
 const fetcher=(async(url:string,init:RequestInit)=>{
  const path=new URL(url).pathname;paths.push(path);
  assert.equal(init.method??'GET','GET','snapshot reads never mutate queue');
  if(paths.length===1)return Response.json({sha:firstSha,encoding:'none',content:''});
  assert.equal((init.headers as Record<string,string>).accept,'application/vnd.github.raw+json');
  return Response.json(path===`/repos/owner/repo/git/blobs/${firstSha}`?first:advanced);
 }) as typeof fetch;
 const snapshot=await new GitHubQueueStore('owner/repo','token',fetcher).read();
 assert.equal(snapshot.revision,firstSha);
 assert.equal(snapshot.state.enabled,false,'body must belong to the exact metadata revision, not the advanced branch');
 assert.deepEqual(paths,['/repos/owner/repo/contents/state.json',`/repos/owner/repo/git/blobs/${firstSha}`]);
});

test('immutable raw queue blob HTTP failures fail closed without retrying the mutable branch',async()=>{
 for(const status of [403,404,500]) {
  const paths:string[]=[];const sha='b'.repeat(40);
  const fetcher=(async(url:string)=>{
   paths.push(new URL(url).pathname);
   return paths.length===1?Response.json({sha,encoding:'none',content:''}):new Response('{}',{status});
  }) as typeof fetch;
  await assert.rejects(new GitHubQueueStore('owner/repo','token',fetcher).read(),new RegExp(`QUEUE_RAW_${status}`));
  assert.deepEqual(paths,['/repos/owner/repo/contents/state.json',`/repos/owner/repo/git/blobs/${sha}`]);
 }
});
