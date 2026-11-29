/** Controlled transport tests, plus real local FFmpeg decoding of explicitly SYNTHETIC fixtures. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describeMedia, readCompleteMedia, inspectCompleteMp4, isConfirmedMediaDefect, certifyCompleteMedia, type CompleteMediaControl } from './full-media';
import type { MediaCertificate } from '../../../src/lib/mystery-shopper/quality-loop/full-media-budget';
const origin='https://atomivid.vercel.app',url='https://msyxczcdjhbednmfzxqq.supabase.co/storage/v1/object/sign/audio/test.mp3?token=PRIVATE_SYNTHETIC';
const bytes=Buffer.from('complete-fixture-bytes'),etag='"test-version"';
const headers=()=>({'content-length':String(bytes.length),'content-type':'audio/mpeg',etag});
function transport(body:Buffer=bytes,changes:Record<string,string>={},status=206):typeof fetch{return (async(_u:unknown,init:RequestInit={})=>new Response(init.method==='HEAD'?null:new Uint8Array(body),{status:init.method==='HEAD'?200:status,headers:{...headers(),...(init.method==='HEAD'?{}:{'content-range':`bytes 0-${bytes.length-1}/${bytes.length}`}),...changes}})) as typeof fetch;}
test('HEAD computes exact total and version without reading payload or leaking a query in identity',async()=>{
 const a=await describeMedia(url,origin,'privatecookie',transport());const b=await describeMedia(url.replace('PRIVATE_SYNTHETIC','OTHER'),origin,'',transport());assert.equal(a.bytes,bytes.length);assert.equal(a.objectId,b.objectId);assert.match(a.objectId,/^[a-f0-9]{64}$/);
});
test('full read requires correct total range, length, strong ETag and every byte',async()=>{
 const meta=await describeMedia(url,origin,'',transport());assert.deepEqual(await readCompleteMedia(meta,origin,'',transport()),bytes);
 for(const [body,h,status] of [[bytes.subarray(0,-1),{},206],[bytes,{'content-range':`bytes 0-5/${bytes.length}`},206],[bytes,{etag:'"changed"'},206],[bytes,{'content-length':'6'},206],[bytes,{},412],[Buffer.concat([bytes,bytes]),{},206]] as [Buffer,Record<string,string>,number][])
  await assert.rejects(readCompleteMedia(meta,origin,'',transport(body,h,status)),/MEDIA_/);
});
test('unknown or oversized size, weak ETag and unexpected MIME fail at HEAD',async()=>{
 for(const h of [{'content-length':'0'},{'content-length':'999999999'},{'content-length':'invalid'},{etag:'W/"weak"'},{'content-type':'text/html'}] as Record<string,string>[])await assert.rejects(describeMedia(url,origin,'',transport(bytes,h)),/MEDIA_/);
});
test('cookies stay same-origin; redirects are bounded and never follow arbitrary hosts',async()=>{
 const captured:RequestInit[]=[];const fake=(async(_u:unknown,init:RequestInit)=>{captured.push(init);return new Response(null,{status:200,headers:headers()});}) as typeof fetch;
 await describeMedia(url,origin,'SECRETCOOKIE',fake);assert.equal(new Headers(captured[0].headers).get('cookie'),null);
 const evil=(async()=>new Response(null,{status:302,headers:{location:'https://evil.example/a'}})) as typeof fetch;
 await assert.rejects(describeMedia(url,origin,'SECRETCOOKIE',evil),/MEDIA_SOURCE_NOT_AUTHORIZED/);
});
test('admission refusal precedes any GET; no retry on denied transfer',async()=>{
 let gets=0;const fake=(async(_u:unknown,init:RequestInit={})=>{if(init.method!=='HEAD')gets++;return new Response(null,{status:200,headers:headers()});}) as typeof fetch;
 const control:CompleteMediaControl={lookup:async()=>null,reserve:async()=>{throw new Error('MEDIA_CYCLE_BYTES_EXHAUSTED');},remember:async()=>assert.fail('no proof')};
 await assert.rejects(certifyCompleteMedia(url,origin,'','audio-podcast','a'.repeat(40),{evaluate:async()=>null},control,async()=>false,fake),/BYTES_EXHAUSTED/);assert.equal(gets,0);
});
test('real full decode of SYNTHETIC MP3; digest, receipt restore and unchanged-version zero-payload reuse',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'full-media-test-'));
 try{
  const f=join(dir,'synthetic.mp3');execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','sine=frequency=440:duration=1','-c:a','libmp3lame',f]);const payload=readFileSync(f);
  let reads=0,reserved=0,remembered:MediaCertificate|null=null;
  const fake=(async(_u:unknown,init:RequestInit={})=>{if(init.method!=='HEAD'){reads++;assert.equal(reserved,payload.length);assert.equal(new Headers(init.headers).get('if-match'),etag);}return new Response(init.method==='HEAD'?null:new Uint8Array(payload),{status:200,headers:{'content-length':String(payload.length),'content-type':'audio/mpeg',etag}});}) as typeof fetch;
  const control:CompleteMediaControl={lookup:async()=>remembered,reserve:async(_id,n)=>{reserved+=n;},remember:async c=>{remembered=JSON.parse(JSON.stringify(c));}};
  // Controlled playback double; this is NOT a claim of native browser playback.
  const page={evaluate:async()=>({played:true,currentTime:0.1,error:null,canPlay:'probably'})};
  const first=await certifyCompleteMedia(url,origin,'','audio-podcast','a'.repeat(40),page,control,async()=>false,fake);assert.equal(first.reused,false);assert.equal(first.bytesRead,payload.length);assert.equal(first.certificate.fullDecode,true);assert.match(first.certificate.sha256,/^[a-f0-9]{64}$/);
  const second=await certifyCompleteMedia(url,origin,'','audio-podcast','b'.repeat(40),page,control,async()=>false,fake);assert.equal(second.reused,true);assert.equal(second.bytesRead,0);assert.equal(reads,1);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('MP4 atom bounds: front/end moov accepted only with complete declared mdat; truncated and over-wide boxes rejected',()=>{
 const atom=(name:string,n=8)=>{const b=Buffer.alloc(n);b.writeUInt32BE(n,0);b.write(name,4);return b;};
 const front=Buffer.concat([atom('ftyp'),atom('moov'),atom('mdat',100)]),end=Buffer.concat([atom('ftyp'),atom('mdat',100),atom('moov')]);
 assert.equal(inspectCompleteMp4(front).fastStart,true);assert.equal(inspectCompleteMp4(end).fastStart,false);
 assert.throws(()=>inspectCompleteMp4(front.subarray(0,-1)),/TRUNCATED_BOX/);
 assert.throws(()=>inspectCompleteMp4(Buffer.concat([atom('ftyp'),atom('moov')])),/MISSING_REQUIRED/);
 const wide=Buffer.alloc(16);wide.writeUInt32BE(1,0);wide.write('mdat',4);wide.writeBigUInt64BE(BigInt(2)**BigInt(63),8);assert.throws(()=>inspectCompleteMp4(wide),/INVALID_BOX/);
});

test('complete tail-moov SYNTHETIC H264/AAC file: all frames decoded, actual browser probe where Chrome exists',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'complete-mp4-'));let browser:{close():Promise<void>}|null=null;
 try{
  const f=join(dir,'synthetic-tail-moov.mp4');execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc=size=180x320:rate=5','-f','lavfi','-i','sine=frequency=440','-t','2','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac',f]);const payload=readFileSync(f);
  assert.equal(inspectCompleteMp4(payload).fastStart,false);
  const fake=(async(_u:unknown,init:RequestInit={})=>new Response(init.method==='HEAD'?null:new Uint8Array(payload),{status:200,headers:{'content-length':String(payload.length),'content-type':'video/mp4',etag}})) as typeof fetch;
  let proof:MediaCertificate|null=null;const control:CompleteMediaControl={lookup:async()=>null,reserve:async()=>{},remember:async c=>{proof=c;}};
  let page:{evaluate(fn:string):Promise<unknown>}={evaluate:async()=>({played:true,currentTime:0.1,error:null,canPlay:'probably'})};
  const chrome='/usr/bin/google-chrome';
  if(existsSync(chrome)){
   // Real local browser, fixture bytes only. No remote media or QA account.
   const pw=await import(process.env.PLAYWRIGHT_MODULE||'playwright');browser=await pw.chromium.launch({headless:true,executablePath:chrome});
   page=await (browser as unknown as {newPage():Promise<typeof page>}).newPage();
  }else{if(process.env.CI==='true'||process.env.CI==='1')assert.fail('CI requires actual Chrome H264 instrument');t.diagnostic('Browser is a controlled double locally; authentic Chrome playback remains a CI/native gate.');}
  const r=await certifyCompleteMedia(url,origin,'','reels','c'.repeat(40),page,control,async()=>false,fake);
  assert.equal(r.certificate.fullDecode,true);assert.equal(r.certificate.aspect,'9:16');assert.equal(r.certificate.browserPlayed,true);assert.ok(proof);
  // A mislabeled MP4 must never certify an MP3, even when FFmpeg could auto-detect and decode it.
  const mislabeled=(async(_u:unknown,init:RequestInit={})=>new Response(init.method==='HEAD'?null:new Uint8Array(payload),{status:200,headers:{'content-length':String(payload.length),'content-type':'audio/mpeg',etag}})) as typeof fetch;
  await assert.rejects(certifyCompleteMedia(url,origin,'','audio-podcast','c'.repeat(40),page,control,async()=>false,mislabeled),/MEDIA_COMPLETE_DECODE_OR_PRODUCT_FAILED/);
 }finally{if(browser)await browser.close();rmSync(dir,{recursive:true,force:true});}
});

test('confirmed complete-container/decode defects are FAIL, admission or transport uncertainty remains BLOCKED',()=>{
 for(const code of ['MEDIA_MP4_TRUNCATED_BOX','MEDIA_MP4_INVALID_BOX','MEDIA_MP4_MISSING_REQUIRED_BOX','MEDIA_COMPLETE_DECODE_OR_PRODUCT_FAILED'])assert.equal(isConfirmedMediaDefect(code),true);
 for(const code of ['MEDIA_BODY_TRUNCATED','MEDIA_CYCLE_BYTES_EXHAUSTED','MEDIA_COMPLETE_RESPONSE_MISMATCH','MEDIA_LEASE_FENCED'])assert.equal(isConfirmedMediaDefect(code),false);
});

test('a video product never plays an audio element because its response is audio/mpeg',async()=>{
 let reserved=false;const control:CompleteMediaControl={lookup:async()=>null,reserve:async()=>{reserved=true;},remember:async()=>assert.fail('no certificate')};
 await assert.rejects(certifyCompleteMedia(url,origin,'','youtube','c'.repeat(40),{evaluate:async()=>assert.fail('no audio-only playback for video')},control,async()=>false,transport()),/MEDIA_COMPLETE_DECODE_OR_PRODUCT_FAILED/);assert.equal(reserved,false);
});

test('unavailable pinned ffprobe is BLOCKED before any HEAD, GET, reservation or certificate',async()=>{
 const ffprobe=(await import('@ffprobe-installer/ffprobe')).default;
 const original=ffprobe.path;const dir=mkdtempSync(join(tmpdir(),'missing-validator-'));
 let requests=0,reservations=0;
 try{
  const fixture=join(dir,'synthetic-valid.mp3');execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','sine=frequency=440:duration=0.1','-c:a','libmp3lame',fixture]);const payload=readFileSync(fixture);
  ffprobe.path=join(dir,'absent-ffprobe');
  const fake=(async(_u:unknown,init:RequestInit={})=>{requests++;return new Response(init.method==='HEAD'?null:new Uint8Array(payload),{status:200,headers:{'content-length':String(payload.length),'content-type':'audio/mpeg',etag}});}) as typeof fetch;
  const control:CompleteMediaControl={lookup:async()=>null,reserve:async()=>{reservations++;},remember:async()=>assert.fail('unavailable validator must never certify')};
  await assert.rejects(certifyCompleteMedia(url,origin,'','audio-podcast','c'.repeat(40),{evaluate:async()=>assert.fail('no playback without validator')},control,async()=>false,fake),/MEDIA_VALIDATOR_UNAVAILABLE/);
  assert.equal(requests,0);assert.equal(reservations,0);assert.equal(isConfirmedMediaDefect('MEDIA_VALIDATOR_UNAVAILABLE'),false);
 }finally{ffprobe.path=original;rmSync(dir,{recursive:true,force:true});}
});
