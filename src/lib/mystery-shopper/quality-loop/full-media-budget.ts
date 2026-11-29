/** Technical transfer admission in the EXISTING CAS state. Not a financial ledger. */
import { mediaTransferAdmission, plannedMonthlyBytes, MONTHLY_AUTHORIZED_BYTES, type MediaRun } from './media-budget';
import type { Queue, Product } from './model';
export const MAX_FULL_FILE_BYTES = 64 * 1024 ** 2;
export const FULL_MEDIA_CYCLE_CAP = 512 * 1024 ** 2;
// Three owner-scoped metadata responses, each capped at64KiB, per automatic/operator cycle.
export const FULL_METADATA_MONTHLY_BYTES = (48 + 4) * 31 * 3 * 65536;
export const combinedMediaPlan = () => plannedMonthlyBytes() + FULL_MEDIA_CYCLE_CAP + FULL_METADATA_MONTHLY_BYTES;
function combinedQuotaOk(snapshot:unknown):boolean {
 const s=snapshot as {egress:{usedGb:number;quotaGb:number};cachedEgress:{usedGb:number;quotaGb:number}};
 return combinedMediaPlan()<=MONTHLY_AUTHORIZED_BYTES && [s.egress,s.cachedEgress].every(q=>combinedMediaPlan()/1024**3<(q.quotaGb-q.usedGb)*0.01);
}
/** Only metadata outside payload slots; no fabricated trigger and no body-read allowance. */
export function fullMetadataAllowed(snapshot:unknown,run:MediaRun,now:Date):boolean {
 const a=mediaTransferAdmission(snapshot,run,now);
 const automaticMetadata=run.trigger==='schedule' && /^cron-\d{4}-\d{2}-\d{2}T\d{2}:(00|30):00\.000Z$/.test(run.cycleId) && a.reason==='NOT_A_MEDIA_SLOT_OR_ALLOWANCE_USED';
 return (a.allowed || automaticMetadata) && combinedQuotaOk(snapshot);
}
export type MediaCertificate = { version:'complete-media/1'; objectId:string; product:Product; etag:string; bytes:number; sha256:string; verifiedAt:string; servedSha:string; durationSeconds:number; audioTracks:number; videoCodec:string|null; audioCodec:string|null; aspect:string|null; fullDecode:true; browserPlayed:boolean };
type TransferState = { version:1; cycleStart:string; cycleEnd:string; reservedBytes:number; reservations:Record<string,number>; certificates:Record<string,MediaCertificate> };
type WithMedia = Queue & { mediaCertification?:TransferState };
export const strongETag = (s:string|null):s is string => typeof s==='string' && /^"[\x21\x23-\x7e]{1,200}"$/.test(s);
export function validCertificate(c:MediaCertificate):boolean {
 return ['youtube','reels','audio-podcast','video-podcast'].includes(c?.product) && c?.version==='complete-media/1' && /^[a-f0-9]{64}$/.test(c.objectId) && /^[a-f0-9]{64}$/.test(c.sha256) && /^[a-f0-9]{40}$/.test(c.servedSha) && strongETag(c.etag) && Number.isSafeInteger(c.bytes) && c.bytes>0 && c.bytes<=MAX_FULL_FILE_BYTES && Number.isFinite(c.durationSeconds) && c.durationSeconds>0 && c.audioTracks>0 && c.fullDecode===true && typeof c.browserPlayed==='boolean' && Number.isFinite(Date.parse(c.verifiedAt));
}
function transferState(q:Queue,snapshot:unknown):TransferState {
 const s=snapshot as {cycleStart:string;cycleEnd:string};const m=(q as WithMedia).mediaCertification;
 if(m && (m.version!==1 || !Number.isSafeInteger(m.reservedBytes) || m.reservedBytes<0 || m.reservedBytes>FULL_MEDIA_CYCLE_CAP || !m.reservations || !m.certificates))throw new Error('MEDIA_TRANSFER_STATE_INVALID');
 if(m && Object.values(m.reservations).reduce((n,v)=>n+(Number.isSafeInteger(v)&&v>0?v:NaN),0)!==m.reservedBytes)throw new Error('MEDIA_TRANSFER_STATE_INVALID');
 if(m && m.cycleStart===s.cycleStart && m.cycleEnd===s.cycleEnd)return m;
 if(m && !(Date.parse(m.cycleEnd)<=Date.parse(s.cycleStart)))throw new Error('MEDIA_CYCLE_RESET_REJECTED');
 return (q as WithMedia).mediaCertification={version:1,cycleStart:s.cycleStart,cycleEnd:s.cycleEnd,reservedBytes:0,reservations:{},certificates:{}};
}
export function reserveFullTransfer(q:Queue,token:string,snapshot:unknown,run:MediaRun,objectId:string,bytes:number,now:Date):void {
 if(!Number.isFinite(now.getTime()) || !q.enabled || q.lease?.token!==token || q.lease.cycleId!==run.cycleId || !Number.isFinite(Date.parse(q.lease.expiresAt)) || Date.parse(q.lease.expiresAt)<=now.getTime())throw new Error('MEDIA_LEASE_FENCED');
 if(!mediaTransferAdmission(snapshot,run,now).allowed)throw new Error('MEDIA_ADMISSION_DENIED');
 const combinedPlan=combinedMediaPlan();
 if(!combinedQuotaOk(snapshot))throw new Error('MEDIA_COMBINED_HEADROOM_INSUFFICIENT');
 if(combinedPlan>MONTHLY_AUTHORIZED_BYTES)throw new Error('MEDIA_COMBINED_PLAN_EXCEEDED');
 if(!/^[a-f0-9]{64}$/.test(objectId) || !Number.isSafeInteger(bytes) || bytes<=0 || bytes>MAX_FULL_FILE_BYTES)throw new Error('MEDIA_LENGTH_NOT_ADMITTED');
 const m=transferState(q,snapshot);const key=run.cycleId+':'+objectId;
 if(Object.hasOwn(m.reservations,key))throw new Error('MEDIA_ALREADY_RESERVED_NO_RETRY');
 if(Object.keys(m.reservations).length>=128 || m.reservedBytes+bytes>FULL_MEDIA_CYCLE_CAP)throw new Error('MEDIA_CYCLE_BYTES_EXHAUSTED');
 // Charge the entire attempt BEFORE GET. No refund on crash, timeout or ambiguous completion.
 m.reservedBytes+=bytes;m.reservations[key]=bytes;
}
export function certificateFor(q:Queue,objectId:string,now:Date):MediaCertificate|null {
 const m=(q as WithMedia).mediaCertification;const c=m?.certificates?.[objectId];
 return m && m.version===1 && Number.isSafeInteger(m.reservedBytes) && m.reservedBytes>=0 && m.reservedBytes<=FULL_MEDIA_CYCLE_CAP && now.getTime()>=Date.parse(m.cycleStart) && now.getTime()<Date.parse(m.cycleEnd) && c && validCertificate(c) && Date.parse(c.verifiedAt)<=now.getTime() ? c : null;
}
export function rememberCertificate(q:Queue,token:string,cycleId:string,c:MediaCertificate,now:Date):void {
 if(!Number.isFinite(now.getTime()) || !q.enabled || q.lease?.token!==token || q.lease.cycleId!==cycleId || !Number.isFinite(Date.parse(q.lease.expiresAt)) || Date.parse(q.lease.expiresAt)<=now.getTime())throw new Error('MEDIA_LEASE_FENCED');
 const m=(q as WithMedia).mediaCertification;
 if(!m || !validCertificate(c) || Date.parse(c.verifiedAt)>now.getTime() || Date.parse(c.verifiedAt)<Date.parse(m.cycleStart) || m.reservations[cycleId+':'+c.objectId]!==c.bytes)throw new Error('MEDIA_CERTIFICATE_NOT_RESERVED');
 m.certificates[c.objectId]=c;
}
