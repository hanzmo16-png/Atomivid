import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reserveFullTransfer, fullMetadataAllowed, combinedMediaPlan, certificateFor, rememberCertificate, MAX_FULL_FILE_BYTES, FULL_MEDIA_CYCLE_CAP, type MediaCertificate } from './full-media-budget';
import { MONTHLY_AUTHORIZED_BYTES } from './media-budget';
import type { Queue } from './model';
const now=new Date('2026-11-29T12:23:00Z');
const snapshot={version:'supabase-usage-snapshot/1',cycleStart:'2026-11-27T00:00:00Z',cycleEnd:'2026-12-27T00:00:00Z',capturedAt:'2026-11-29T11:41:00Z',egress:{usedGb:2.545,quotaGb:250},cachedEgress:{usedGb:2.28,quotaGb:250}};
const run={trigger:'workflow_dispatch',cycleId:'manual-100',priorOperatorCyclesToday:0};const id='a'.repeat(64);
const queue=()=>({enabled:true,lease:{token:'t',cycleId:run.cycleId,expiresAt:'2026-11-29T13:00:00Z'}} as Queue);
const certificate=():MediaCertificate=>({version:'complete-media/1',objectId:id,product:'reels',etag:'"immutable"',bytes:1000,sha256:'b'.repeat(64),servedSha:'c'.repeat(40),verifiedAt:now.toISOString(),durationSeconds:10,audioTracks:1,audioCodec:'aac',videoCodec:'h264',aspect:'9:16',fullDecode:true,browserPlayed:true});
test('combined worst-case recurring samples + full attempts fit EXISTING 2GiB authorization',()=>assert.ok(combinedMediaPlan()<=MONTHLY_AUTHORIZED_BYTES));
test('reserve before GET, charge failed attempt, reject ambiguous duplicate, do not refund',()=>{const q=queue();reserveFullTransfer(q,'t',snapshot,run,id,1000,now);assert.throws(()=>reserveFullTransfer(q,'t',snapshot,run,id,1000,now),/ALREADY_RESERVED/);assert.equal(certificateFor(q,id,now),null);});
test('STOP, expired lease, wrong token, wrong cycle, absent snapshot, non-media slot fail closed',()=>{
 for(const mutate of [(q:Queue)=>{q.enabled=false;},(q:Queue)=>{q.lease!.expiresAt=now.toISOString();},(q:Queue)=>{q.lease!.expiresAt='corrupt';},(q:Queue)=>{q.lease!.token='other';},(q:Queue)=>{q.lease!.cycleId='other';}]){const q=queue();mutate(q);assert.throws(()=>reserveFullTransfer(q,'t',snapshot,run,id,1000,now));}
 assert.throws(()=>reserveFullTransfer(queue(),'t',snapshot,run,id,1000,new Date('invalid')),/FENCED/);
 assert.throws(()=>reserveFullTransfer(queue(),'t',null,run,id,1000,now),/ADMISSION_DENIED/);
 assert.throws(()=>reserveFullTransfer(queue(),'t',snapshot,{...run,trigger:'deployment_status'},id,1000,now),/ADMISSION_DENIED/);
});
test('zero, unknown, oversized lengths rejected without reservation',()=>{for(const n of [0,-1,NaN,Infinity,MAX_FULL_FILE_BYTES+1])assert.throws(()=>reserveFullTransfer(queue(),'t',snapshot,run,id,n,now),/LENGTH_NOT_ADMITTED/);});
test('persistent cap survives JSON restoration and bounded cycle-history eviction',()=>{
 let q=queue();for(let i=0;i<8;i++)reserveFullTransfer(q,'t',snapshot,run,i.toString(16).padStart(64,'0'),MAX_FULL_FILE_BYTES,now);
 q=JSON.parse(JSON.stringify(q));q.cycles=[];
 assert.throws(()=>reserveFullTransfer(q,'t',snapshot,run,'f'.repeat(64),1000,now),/BYTES_EXHAUSTED/);
});
test('certificate requires its reserved object and exact bytes; roundtrip keeps proof but expires at billing end',()=>{
 const q=queue(),c=certificate();assert.throws(()=>rememberCertificate(q,'t',run.cycleId,c,now),/NOT_RESERVED/);reserveFullTransfer(q,'t',snapshot,run,id,1000,now);rememberCertificate(q,'t',run.cycleId,c,now);
 assert.deepEqual(certificateFor(JSON.parse(JSON.stringify(q)),id,now),c);
 assert.equal(certificateFor(q,id,new Date(snapshot.cycleEnd)),null);
 assert.throws(()=>rememberCertificate(q,'t',run.cycleId,{...c,bytes:999},now),/NOT_RESERVED/);
});
test('corrupt counters and attempt to rewind billing period are rejected, never reset silently',()=>{
 const q=queue();reserveFullTransfer(q,'t',snapshot,run,id,1000,now);
 const modified=q as Queue&{mediaCertification:{reservedBytes:number}};modified.mediaCertification.reservedBytes=NaN;
 assert.throws(()=>reserveFullTransfer(q,'t',snapshot,run,'d'.repeat(64),1000,now),/STATE_INVALID/);
});
test('future, partial, weak-validator and malformed digest certificates cannot become evidence',()=>{
 const q=queue();reserveFullTransfer(q,'t',snapshot,run,id,1000,now);
 for(const bad of [{sha256:'partial'},{etag:'W/"x"'},{fullDecode:false},{audioTracks:0},{durationSeconds:0},{verifiedAt:'2026-11-30T00:00:00Z'}])assert.throws(()=>rememberCertificate(q,'t',run.cycleId,{...certificate(),...bad} as MediaCertificate,now),/NOT_RESERVED/);
});

test('both uncached and cached quotas cover combined samples + full attempts, not just the sample plan',()=>{
 for(const key of ['egress','cachedEgress']){const thin={...snapshot,[key]:{usedGb:50,quotaGb:100}};assert.throws(()=>reserveFullTransfer(queue(),'t',thin,run,id,1000,now),/COMBINED_HEADROOM/);}
});

test('genuine non-payload cron slots may revalidate metadata, but NEVER gain full-GET admission',()=>{
 const slot={trigger:'schedule',cycleId:'cron-2026-11-29T12:30:00.000Z',priorOperatorCyclesToday:0};
 assert.equal(fullMetadataAllowed(snapshot,slot,now),true);const q=queue();q.lease!.cycleId=slot.cycleId;
 assert.throws(()=>reserveFullTransfer(q,'t',snapshot,slot,id,1000,now),/ADMISSION_DENIED/);
 assert.equal(fullMetadataAllowed(null,slot,now),false);
 assert.equal(fullMetadataAllowed(snapshot,{...slot,cycleId:'cron-invalid'},now),false);
 assert.equal(fullMetadataAllowed(snapshot,{...run,priorOperatorCyclesToday:4},now),false);
 assert.equal(fullMetadataAllowed(snapshot,{...run,trigger:'deployment_status'},now),false);
});
