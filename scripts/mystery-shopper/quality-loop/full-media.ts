/** Complete existing-object verification: no render, provider SDK, financial key or public evidence. */
import { createHash } from 'node:crypto';
import { mkdtemp, writeFile, rm, statfs } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mediaURL } from './media';
import { validateMedia, assertMediaToolsReady } from '../../../src/lib/mystery-shopper/media';
import { probePlayback } from './playback-probe';
import { MAX_FULL_FILE_BYTES, strongETag, type MediaCertificate } from '../../../src/lib/mystery-shopper/quality-loop/full-media-budget';
import type { Product } from '../../../src/lib/mystery-shopper/quality-loop/model';
export const isConfirmedMediaDefect = (code:string):boolean => ['MEDIA_MP4_TRUNCATED_BOX','MEDIA_MP4_INVALID_BOX','MEDIA_MP4_MISSING_REQUIRED_BOX','MEDIA_COMPLETE_DECODE_OR_PRODUCT_FAILED'].includes(code);
export type CompleteMediaControl = { lookup(id:string):Promise<MediaCertificate|null>; reserve(id:string,bytes:number):Promise<void>; remember(c:MediaCertificate):Promise<void> };
type Page = Parameters<typeof probePlayback>[0];
export async function describeMedia(value:string,origin:string,cookies:string,fetcher:typeof fetch=fetch){
 let u=mediaURL(value,origin);
 for(let i=0;i<3;i++){
  const r=await fetcher(u,{method:'HEAD',headers:u.origin===origin&&cookies?{cookie:cookies}:{},redirect:'manual',signal:AbortSignal.timeout(20000),cache:'no-store'});
  if([301,302,303,307,308].includes(r.status)){await r.body?.cancel();u=mediaURL(new URL(r.headers.get('location')||'',u).href,origin);continue;}
  await r.body?.cancel();
  const length=r.headers.get('content-length');const bytes=length&&/^\d+$/.test(length)?Number(length):NaN;
  const mime=r.headers.get('content-type')?.split(';')[0]||'';const etag=r.headers.get('etag');
  if(r.status!==200 || !Number.isSafeInteger(bytes) || bytes<=0 || bytes>MAX_FULL_FILE_BYTES)throw new Error('MEDIA_LENGTH_NOT_ADMITTED');
  if(!/^(video\/mp4|audio\/(mpeg|mp3))$/.test(mime) || !strongETag(etag) || r.headers.get('content-encoding') && r.headers.get('content-encoding')!=='identity')throw new Error('MEDIA_VERSION_OR_TYPE_UNVERIFIED');
  const objectId=createHash('sha256').update(u.origin+u.pathname).digest('hex');
  return {url:u,bytes,mime,etag,objectId};
 }
 throw new Error('MEDIA_REDIRECT_LIMIT');
}
/** Full bounded GET must match the exact HEAD version. A prefix or a changed object is never complete. */
export async function readCompleteMedia(meta:Awaited<ReturnType<typeof describeMedia>>,origin:string,cookies:string,fetcher:typeof fetch=fetch):Promise<Buffer>{
 const c=new AbortController();const timer=setTimeout(()=>c.abort(),120000);
 try{
  const r=await fetcher(meta.url,{headers:{'If-Match':meta.etag,Range:`bytes=0-${meta.bytes-1}`,...(meta.url.origin===origin&&cookies?{cookie:cookies}:{})},redirect:'error',signal:c.signal,cache:'no-store'});
  const length=r.headers.get('content-length');const range=r.headers.get('content-range');
  if(![200,206].includes(r.status)||r.headers.get('etag')!==meta.etag||length!==String(meta.bytes)||r.headers.get('content-type')?.split(';')[0]!==meta.mime||(r.status===206&&range!==`bytes 0-${meta.bytes-1}/${meta.bytes}`)||r.headers.get('content-encoding')&&r.headers.get('content-encoding')!=='identity'){
   await r.body?.cancel();throw new Error('MEDIA_COMPLETE_RESPONSE_MISMATCH');
  }
  const reader=r.body?.getReader();if(!reader)throw new Error('MEDIA_EMPTY');let n=0;const parts:Uint8Array[]=[];
  try{while(true){const x=await reader.read();if(x.done)break;if(x.value){n+=x.value.byteLength;if(n>meta.bytes)throw new Error('MEDIA_BODY_OVERFLOW');parts.push(x.value);}}}finally{await reader.cancel();}
  if(n!==meta.bytes)throw new Error('MEDIA_BODY_TRUNCATED');return Buffer.concat(parts,n);
 }finally{clearTimeout(timer);c.abort();}
}
/** ISO-BMFF top-level bounds. Header/tail metadata alone cannot call this on missing mdat bytes. */
export function inspectCompleteMp4(bytes:Buffer){
 let offset=0,moovOffset=-1,mdatOffset=-1,ftyp=false;
 while(offset<bytes.length){
  if(bytes.length-offset<8)throw new Error('MEDIA_MP4_TRUNCATED_BOX');
  const size32=bytes.readUInt32BE(offset);const type=bytes.toString('ascii',offset+4,offset+8);let size=size32,header=8;
  if(size32===1){if(bytes.length-offset<16)throw new Error('MEDIA_MP4_TRUNCATED_BOX');const wide=bytes.readBigUInt64BE(offset+8);if(wide>BigInt(Number.MAX_SAFE_INTEGER))throw new Error('MEDIA_MP4_INVALID_BOX');size=Number(wide);header=16;}
  if(size32===0)size=bytes.length-offset;
  if(size<header || offset+size>bytes.length)throw new Error('MEDIA_MP4_TRUNCATED_BOX');
  if(type==='ftyp')ftyp=true;if(type==='moov')moovOffset=offset;if(type==='mdat'&&mdatOffset<0)mdatOffset=offset;
  offset+=size;
 }
 if(!ftyp || moovOffset<0 || mdatOffset<0)throw new Error('MEDIA_MP4_MISSING_REQUIRED_BOX');
 return {moovOffset,mdatOffset,fastStart:moovOffset<mdatOffset};
}
export async function certifyCompleteMedia(value:string,origin:string,cookies:string,product:Product,servedSha:string,page:Page,control:CompleteMediaControl,stopped:()=>Promise<boolean>,fetcher:typeof fetch=fetch){
 if(await stopped())throw new Error('STOPPED');
 await assertMediaToolsReady(); // Before HEAD, reservation or body reads; failure is BLOCKED.
 const meta=await describeMedia(value,origin,cookies,fetcher);
 if(product==='audio-podcast'?!/^audio\/(mpeg|mp3)$/.test(meta.mime):meta.mime!=='video/mp4')throw new Error('MEDIA_COMPLETE_DECODE_OR_PRODUCT_FAILED');
 const cached=await control.lookup(meta.objectId);
 if(cached && cached.product===product && cached.etag===meta.etag && cached.bytes===meta.bytes && cached.browserPlayed){
  return {certificate:cached,bytesRead:0,reused:true};
 }
 const fs=await statfs(tmpdir());if(fs.bavail*fs.bsize<meta.bytes+16*1024**2)throw new Error('MEDIA_DISK_CAPACITY_UNVERIFIED');
 await control.reserve(meta.objectId,meta.bytes); // CAS persisted before any payload transfer.
 if(await stopped())throw new Error('STOPPED');
 const bytes=await readCompleteMedia(meta,origin,cookies,fetcher);if(meta.mime==='video/mp4')inspectCompleteMp4(bytes);const sha256=createHash('sha256').update(bytes).digest('hex');
 const dir=await mkdtemp(join(tmpdir(),'ms-complete-'));
 try{
  const file=join(dir,meta.mime==='video/mp4'?'asset.mp4':'asset.mp3');await writeFile(file,bytes,{mode:0o600});
  let coverage={frames:0,seconds:0};
  const report=await validateMedia(file,{fullDecodeTimeoutMs:120000,onFullDecode:c=>{coverage=c;}});
  const expectedAspect=product==='reels'?'9:16':product==='youtube'||product==='video-podcast'?'16:9':null;
  if(product==='audio-podcast'&&report.container!=='mp3' || !(coverage.seconds>0) || meta.mime==='video/mp4'&&!(coverage.frames>0) || report.decodeErrors.length || !report.exists || !report.durationSeconds || report.audioTracks<1 || expectedAspect&&report.aspect!==expectedAspect || meta.mime==='video/mp4'&&!report.videoCodec)throw new Error('MEDIA_COMPLETE_DECODE_OR_PRODUCT_FAILED');
  if(await stopped())throw new Error('STOPPED');
  const playback=await probePlayback(page,{base64:bytes.toString('base64'),mime:meta.mime});
  const certificate:MediaCertificate={version:'complete-media/1',objectId:meta.objectId,product,etag:meta.etag,bytes:meta.bytes,sha256,verifiedAt:new Date().toISOString(),servedSha,durationSeconds:report.durationSeconds,audioTracks:report.audioTracks,videoCodec:report.videoCodec,audioCodec:report.audioCodec,aspect:report.aspect,fullDecode:true,browserPlayed:playback.played&&playback.currentTime>0};
  await control.remember(certificate);
  return {certificate,bytesRead:bytes.length,reused:false};
 }finally{await rm(dir,{recursive:true,force:true});}
}
