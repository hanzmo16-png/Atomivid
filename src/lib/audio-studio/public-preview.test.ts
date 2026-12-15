import test from "node:test";
import assert from "node:assert/strict";
import { verifyMp3Preview } from "./public-preview";
const audio=()=>{const b=new Uint8Array(1024);b.set([0xff,0xfb,0x90,0x64]);return b;};
function response(bytes: Uint8Array=audio(), type="audio/mpeg",status=206, range="bytes 0-1023/50000") {
 return new Response(new Uint8Array(bytes).buffer,{status,headers:{"content-type":type,"content-range":range,"content-length":String(bytes.length)}});
}
test("rejects successful text responses that the former bytes-only probe accepted",async()=>{
 await assert.rejects(verifyMp3Preview(response(new TextEncoder().encode("upstream error"),"text/plain")));
});
test("rejects a successful audio MIME response containing JSON or HTML",async()=>{
 for(const s of ['{"error":"quota"}','<html>error</html>'])await assert.rejects(verifyMp3Preview(response(new TextEncoder().encode(s.padEnd(1024," ")))));
});
test("accepts bounded MPEG header evidence, without claiming complete playback",async()=>{
 await verifyMp3Preview(response());
});
test("rejects an ignored Range, incorrect origin, oversized response or invalid MPEG header",async()=>{
 await assert.rejects(verifyMp3Preview(response(audio(),"audio/mpeg",200)));
 await assert.rejects(verifyMp3Preview(response(audio(),"audio/mpeg",206,"bytes 5-1028/50000")));
 await assert.rejects(verifyMp3Preview(response(new Uint8Array(2048))));
 const invalid=audio();invalid[2]=0xf0;await assert.rejects(verifyMp3Preview(response(invalid)));
});
test("cancels the stream after the bounded snippet",async()=>{
 let cancelled=false;
 const body=new ReadableStream<Uint8Array>({start(c){c.enqueue(audio());},cancel(){cancelled=true;}});
 await verifyMp3Preview(new Response(body,{status:206,headers:{"content-type":"audio/mpeg","content-range":"bytes 0-1023/50000"}}));
 assert.equal(cancelled,true);
});

test("rejects a truncated or oversized stream with otherwise consistent media headers",async()=>{
 for(const size of [128,2048]){
  const body=new ReadableStream<Uint8Array>({start(c){c.enqueue(new Uint8Array(size));c.close();}});
  await assert.rejects(verifyMp3Preview(new Response(body,{status:206,headers:{"content-type":"audio/mpeg","content-range":"bytes 0-1023/50000"}})),/truncated or oversized/);
 }
});
test("assembles fragmented header evidence and cancels on rejected MIME",async()=>{
 const data=audio();let count=0;
 const split=new ReadableStream<Uint8Array>({pull(c){c.enqueue(data.slice(count,count+128));count+=128;}});
 await verifyMp3Preview(new Response(split,{status:206,headers:{"content-type":"audio/mpeg","content-range":"bytes 0-1023/50000"}}));
 let cancelled=false;
 const bad=new ReadableStream<Uint8Array>({start(c){c.enqueue(data);},cancel(){cancelled=true;}});
 await assert.rejects(verifyMp3Preview(new Response(bad,{status:206,headers:{"content-type":"text/plain","content-range":"bytes 0-1023/50000"}})));
 assert.equal(cancelled,true);
});

// A probe failure must remain fatal after all independent public sample checks.
import { spawnSync } from "node:child_process";
test("CLI preserves a failed public sample as nonzero without exposing response payloads",()=>{
 const r=spawnSync(process.execPath,["--import","tsx","--import","./scripts/audio-studio/fixtures/public-preview-fetch.mjs","scripts/audio-studio/public-catalog-check.mjs"],
  {encoding:"utf8",timeout:30_000,env:{PATH:process.env.PATH,NODE_ENV:"test",PREVIEW_FIXTURE_REJECT_ALICE:"1"}});
 assert.equal(r.status,1,r.error?.message);
 assert.match(r.stdout,/PREVIEW_HEADER_ONLY_OK es-public-m-brian/);
 assert.match(r.stderr,/PREVIEW_UNVERIFIED es-public-f-alice HTTP_206_MIME_text\/plain/);
 assert.doesNotMatch(r.stdout+r.stderr,/https:\/\/preview\.invalid/);
});
test("CLI passes only when every public sample and model check is accredited",()=>{
 const r=spawnSync(process.execPath,["--import","tsx","--import","./scripts/audio-studio/fixtures/public-preview-fetch.mjs","scripts/audio-studio/public-catalog-check.mjs"],
  {encoding:"utf8",timeout:30_000,env:{PATH:process.env.PATH,NODE_ENV:"test"}});
 assert.equal(r.status,0,r.stderr||r.error?.message);
 assert.match(r.stdout,/PREVIEW_HEADER_ONLY_OK es-public-f-alice/);
});

test("CLI continues after transport failure, preserves failure and logs no upstream detail",()=>{
 const r=spawnSync(process.execPath,["--import","tsx","--import","./scripts/audio-studio/fixtures/public-preview-fetch.mjs","scripts/audio-studio/public-catalog-check.mjs"],
  {encoding:"utf8",timeout:30_000,env:{PATH:process.env.PATH,NODE_ENV:"test",PREVIEW_FIXTURE_FETCH_FAIL_BRIAN:"1"}});
 assert.equal(r.status,1,r.error?.message);
 assert.match(r.stderr,/PREVIEW_UNVERIFIED es-public-m-brian FETCH_FAILED/);
 assert.match(r.stdout,/PREVIEW_HEADER_ONLY_OK es-public-f-alice/);
 assert.doesNotMatch(r.stdout+r.stderr,/private upstream detail|https:\/\/preview\.invalid/);
});
