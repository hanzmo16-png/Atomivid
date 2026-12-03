/** Observation/preparation only. This cannot reserve money, start work or certify provider capacity. */
import {createHash} from 'node:crypto';
export const CAMPAIGN_CEILINGS={reels:1.5,youtube:2,'audio-podcast':1,'video-podcast':3} as const;
export type CampaignProduct=keyof typeof CAMPAIGN_CEILINGS;
export const REQUIRED_QUOTE_STAGES=['script','voice','visuals','motion_or_avatar','music','render','storage_and_transfer'] as const;
export type IntegralQuote={product:CampaignProduct;servedSha:string;configurationSha256:string;observedAt:string;stages:Array<{stage:string;provider:string;ceilingUsd:number;basis:'verified_ceiling'|'verified_free';reference:string;retryPolicy:'reuse_or_stop'}>};
export function verifyIntegralQuote(value:unknown,product:CampaignProduct,sha:string,configuration:string,now:number){
 const bad=(reason:string)=>({state:'UNKNOWN' as const,reason,maximumUsd:null,quoteSha256:null});
 if(!value||typeof value!=='object')return bad('INTEGRAL_QUOTE_MISSING');
 const q=value as IntegralQuote;
 if(!/^[a-f0-9]{40}$/.test(sha)||!/^[a-f0-9]{64}$/.test(configuration)||q.product!==product||q.servedSha!==sha||q.configurationSha256!==configuration)return bad('QUOTE_CONTEXT_MISMATCH');
 const at=Date.parse(q.observedAt);if(!Number.isFinite(now)||!Number.isFinite(at)||at>now||now-at>60000)return bad('QUOTE_STALE');
 if(!Array.isArray(q.stages)||q.stages.length!==REQUIRED_QUOTE_STAGES.length||q.stages.some(s=>!s||typeof s!=='object'))return bad('QUOTE_STAGES_INCOMPLETE');
 const stages=new Map(q.stages.map(s=>[s.stage,s]));
 if(stages.size!==REQUIRED_QUOTE_STAGES.length)return bad('QUOTE_STAGES_DUPLICATED');
 let total=0;
 for(const stage of REQUIRED_QUOTE_STAGES){
  const s=stages.get(stage);
  if(!s||typeof s.provider!=='string'||!s.provider.trim()||typeof s.reference!=='string'||!s.reference.trim()||!Number.isFinite(s.ceilingUsd)||s.ceilingUsd<0||s.retryPolicy!=='reuse_or_stop'||!['verified_ceiling','verified_free'].includes(s.basis)||s.basis==='verified_free'&&s.ceilingUsd!==0)return bad('QUOTE_STAGE_UNVERIFIED');
  total+=s.ceilingUsd;
 }
 if(!Number.isFinite(total))return bad('QUOTE_STAGE_UNVERIFIED');
 const maximumUsd=Math.ceil((total-Number.EPSILON)*100)/100;
 if(maximumUsd>CAMPAIGN_CEILINGS[product])return bad('QUOTE_EXCEEDS_PROPOSED_CEILING');
 return {state:'QUOTED' as const,reason:'NOT_SPEND_AUTHORIZATION',maximumUsd,quoteSha256:createHash('sha256').update(JSON.stringify(q)).digest('hex')};
}
