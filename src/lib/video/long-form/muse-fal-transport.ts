/** Real Fal transport for the isolated Muse pilot. Never exposed as a production provider.
 * Use only through runMuseSession after an independent durable account admission.
 * No authorization secrets, raw upstream errors, or provider URLs are logged.
 */
import { createHash } from 'node:crypto';
import { MUSE_PILOT } from './muse-pilot';
import type { MuseInput, MuseOutput, MuseTransport } from './muse-session';

const API = 'https://api.fal.ai/v1';
const QUEUE = 'https://queue.fal.run';
const ID = /^[a-zA-Z0-9_-]{8,128}$/;
const SLEEP = (ms: number) => new Promise<void>(resolve=>setTimeout(resolve,ms));
const endpoints = [MUSE_PILOT.imageEndpoint, MUSE_PILOT.videoEndpoint];
function allowedEndpoint(s: string) { if (!(endpoints as readonly string[]).includes(s)) throw new Error('MUSE_ENDPOINT_UNAPPROVED'); }
function moneyCents(x:unknown) {
  if (typeof x !== 'number' && typeof x !== 'string') throw new Error('MUSE_COST_UNVERIFIED');
  const raw=String(x);
  if(!/^\d+(?:\.\d{1,9})?$/.test(raw)) throw new Error('MUSE_COST_UNVERIFIED');
  const [whole,frac='']=raw.split('.');
  const n=BigInt(whole)*BigInt(1_000_000_000)+BigInt(frac.padEnd(9,'0'));
  const cents=Number((n+BigInt(9_999_999))/BigInt(10_000_000));
  if(!Number.isSafeInteger(cents)||cents<=0) throw new Error('MUSE_COST_UNVERIFIED');
  return cents;
}
function mediaURL(v: unknown) {
  if(typeof v!=='string')throw new Error('MUSE_MEDIA_URL_INVALID');
  const url=new URL(v);if(url.protocol!=='https:'||url.username||url.password||url.port||!(url.hostname==='fal.media'||url.hostname.endsWith('.fal.media')))throw new Error('MUSE_MEDIA_HOST_REFUSED');
  return url.toString();
}
function validate(endpoint:string,p:MuseInput) {
  allowedEndpoint(endpoint);
  if(!p.prompt||p.prompt.length>2000||!['16:9','9:16'].includes(p.aspect_ratio))throw new Error('MUSE_INVALID_INPUT');
  if(endpoint===MUSE_PILOT.imageEndpoint) {
    if(p.num_images!==1||p.output_format!=='jpeg'||p.duration!==undefined||p.image_url!==undefined)throw new Error('MUSE_INVALID_IMAGE_INPUT');
  } else if(p.duration!==10||p.resolution!=='720p'||p.num_images!==undefined||p.output_format!==undefined)throw new Error('MUSE_INVALID_VIDEO_INPUT');
  else mediaURL(p.image_url);
}
export function museFalTransport(deps: { apiKey:string; billingKey:string; persistAsset:(id:string,mime:string,bytes:Uint8Array)=>Promise<void>; fetcher?:typeof fetch; sleep?:(ms:number)=>Promise<void> }): MuseTransport {
  if(!deps.apiKey.trim()||!deps.billingKey.trim())throw new Error('MUSE_PILOT_CREDENTIALS_REQUIRED');
  const f=deps.fetcher??fetch, sleep=deps.sleep??SLEEP;
  const headers=(billing=false)=>({Authorization:`Key ${billing?deps.billingKey:deps.apiKey}`,Accept:'application/json'});
  async function json(url:string,init:RequestInit={},billing=false) {
    const r=await f(url,{...init,headers:{...headers(billing),...init.headers},redirect:'error',signal:AbortSignal.timeout(30_000)});
    if(!r.ok)throw new Error(`MUSE_HTTP_${r.status}`);
    return await r.json();
  }
  return {
    async estimateExact(endpoint,payload) {
      validate(endpoint,payload);
      const j=await json(`${API}/models/pricing/estimate?expand=account_pricing`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({items:[{endpoint_id:endpoint,input:payload}]})});
      if(j.currency!=='USD'||j.status!=='complete'||j.confidence!=='exact'||j.pricing!=='account'||j.items?.length!==1||j.items[0]?.endpoint_id!==endpoint||j.items[0]?.status!=='complete')throw new Error('MUSE_PRICE_UNVERIFIED');
      // List price can be higher than a discount, conservatively reserve both.
      return Math.max(moneyCents(j.cost_total),moneyCents(j.cost_subtotal));
    },
    async submitOnce(endpoint,payload) {
      validate(endpoint,payload);
      const j=await json(`${QUEUE}/${endpoint}`,{method:'POST',headers:{'Content-Type':'application/json','X-Fal-No-Retry':'1','X-Fal-Request-Start-Timeout':'180'},body:JSON.stringify(payload)});
      if(typeof j.request_id!=='string'||!ID.test(j.request_id))throw new Error('MUSE_SUBMISSION_ID_UNVERIFIED');
      return {requestId:j.request_id};
    },
    async collect(endpoint,requestId):Promise<MuseOutput> {
      allowedEndpoint(endpoint);if(!ID.test(requestId))throw new Error('MUSE_INVALID_REQUEST_ID');
      const root=endpoint.split('/').slice(0,2).join('/');
      const base=`${QUEUE}/${root}/requests/${encodeURIComponent(requestId)}`;
      let done=false;
      for(let i=0;i<90;i++){
        const j=await json(base+'/status');
        if(j.status==='COMPLETED'&&!j.error&&!j.error_type){done=true;break;}
        if(!['IN_QUEUE','IN_PROGRESS'].includes(j.status))throw new Error('MUSE_JOB_FAILED_OR_UNKNOWN');
        await sleep(5_000);
      }
      if(!done)throw new Error('MUSE_RESULT_PENDING_RECONCILIATION');
      const out=await json(base);
      if(endpoint===MUSE_PILOT.imageEndpoint&&(!Array.isArray(out.images)||out.images.length!==1))throw new Error('MUSE_IMAGE_COUNT_MISMATCH');
      const assetUrl=mediaURL(endpoint===MUSE_PILOT.imageEndpoint?out.images[0]?.url:out.video?.url);
      // No credentials forwarded to media host; stream bound before buffering.
      const response=await f(assetUrl,{redirect:'error',signal:AbortSignal.timeout(90_000)});
      const mime=(response.headers.get('content-type')??'').split(';')[0];
      const max=endpoint===MUSE_PILOT.imageEndpoint?25*1024*1024:100*1024*1024;
      if(!response.ok||!response.body||!(endpoint===MUSE_PILOT.imageEndpoint?['image/jpeg','image/png','image/webp'].includes(mime):mime==='video/mp4'))throw new Error('MUSE_ASSET_UNVERIFIED');
      const reader=response.body.getReader();const parts:Uint8Array[]=[];let size=0;
      try {for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>max){await reader.cancel();throw new Error('MUSE_ASSET_CAP_EXCEEDED');}parts.push(value);}}finally{reader.releaseLock();}
      if(!size)throw new Error('MUSE_ASSET_EMPTY');
      const bytes=Buffer.concat(parts);await deps.persistAsset(requestId,mime,bytes);
      // Billing events are reconciled by exact provider request id. Missing or paginated evidence holds entire pilot.
      let actualCents:number|null=null;
      for(let i=0;i<12;i++){
        const b=await json(`${API}/models/billing-events?request_id=${encodeURIComponent(requestId)}&limit=100`,{},true);
        if(!Array.isArray(b.billing_events)||b.has_more===true||b.next_cursor)throw new Error('MUSE_BILLING_UNVERIFIED');
        const rows=b.billing_events.filter((x:{request_id?:string})=>x.request_id===requestId);
        if(rows.length===1){actualCents=moneyCents(rows[0].cost_total);break;}
        if(rows.length>1)throw new Error('MUSE_MULTIPLE_BILLING_EVENTS_REVIEW');
        await sleep(10_000);
      }
      if(actualCents===null)throw new Error('MUSE_BILLING_PENDING');
      return {requestId,assetUrl,sha256:createHash('sha256').update(bytes).digest('hex'),actualCents};
    },
  };
}
