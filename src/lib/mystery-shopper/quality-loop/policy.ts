import { getFeatureFlags, type FeatureFlags } from "../../video/feature-flags";
/** Default-deny boundary: no generation, no checkout, no data mutations. */
export function targetOrigin(value: string, fixture = false): string {
  const u=new URL(value);
  if (u.username || u.password || u.search || u.hash || u.pathname !== '/' || !['http:','https:'].includes(u.protocol) || (!fixture && !['https://atomivid.vercel.app','https://atomicvid.app'].includes(u.origin))) throw new Error('TARGET_NOT_ALLOWED');
  if(fixture && !['127.0.0.1','localhost'].includes(u.hostname))throw new Error('FIXTURE_MUST_BE_LOCAL');
  return u.origin;
}
/** Next.js Server Action ids are opaque lowercase hex; anything else is never pinned. */
export const SIGN_OUT_ACTION_ID = /^[0-9a-f]{40,128}$/;
export function allowBrowserRequest(input: { url: string; method: string; origin: string; authenticated: boolean; resourceType: string; adminReadback?: boolean; existingEpisodePath?: string | null; signOutActionId?: string | null; nextAction?: string | null }): boolean {
  const u=new URL(input.url);
  if(u.origin!==input.origin)return false;
  // The one authenticated production write: the final sign-out of this QA session, pinned by the
  // caller to the exact Server Action id rendered in the dashboard's «Cerrar sesión» form and
  // consumed after a single use. Any other action id, path, query or method stays denied.
  if(input.method==='POST'&&input.authenticated&&typeof input.signOutActionId==='string'&&SIGN_OUT_ACTION_ID.test(input.signOutActionId)
    &&input.nextAction===input.signOutActionId&&u.pathname==='/dashboard'&&!u.search&&!u.hash&&!u.username&&!u.password&&input.resourceType==='fetch')return true;
  if(!['GET','HEAD','OPTIONS'].includes(input.method)) return !input.authenticated && input.method === 'POST' && u.pathname === '/login';
  // Never let a navigation replay a render/retry/delete through a mutating GET.
  if(u.pathname==='/api/command-center/quality-loop')return input.adminReadback===true&&input.authenticated&&input.method==='GET';
  // A manually selected, owner-rendered episode only. The worker revokes this pin in finally.
  // GET has been audited as SELECT + owner-scoped signed URLs; POST authorizes paid work and is always denied.
  if(u.pathname.startsWith('/api/podcast/v3/'))return input.authenticated&&input.method==='GET'&&input.resourceType==='fetch'&&!u.username&&!u.password&&!u.search&&!u.hash
    &&typeof input.existingEpisodePath==='string'&&input.existingEpisodePath===u.pathname
    &&/^\/api\/podcast\/v3\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(input.existingEpisodePath);
  if(/^\/api\//.test(u.pathname))return /^\/api\/(build-info|audio-studio\/voices|podcast\/v3|command-center\/resource-sentinel)$/.test(u.pathname);
  if(/\/auth\/|\/logout|\/signout|\/retry|\/render|\/generate|\/checkout/.test(u.pathname))return false;
  return !['media','websocket','eventsource'].includes(input.resourceType);
}
export function sentinelStatus(status: number, data: unknown): 'READ' | 'BLOCKED' {
  if(status!==200 || !data || typeof data!=='object')return 'BLOCKED';
  const d=data as Record<string,unknown>;
  if(d.version === 'resource-sentinel-readiness/1') {
    const age=Date.now()-Date.parse(String(d.observedAt));
    const products=d.products as Record<string, {ready?:unknown;reason?:unknown}>|undefined;
    return d.scope==='READ_ONLY_NOT_ATOMIC_ADMISSION' && Number.isFinite(age) && age>=0 && age<=300000
      && !!products && Object.keys(PRODUCT_PROVIDER_IMPACT).every(p=>typeof products[p]?.ready==='boolean' && typeof products[p]?.reason==='string') ? 'READ' : 'BLOCKED';
  }
  // Versioned Resource Sentinel backend contract; unknown remains unknown.
  const sentinel = d.sentinel as { accounts?: unknown[]; accountingScope?: string } | undefined;
  return sentinel?.accountingScope === 'READ_ONLY_NOT_ATOMIC_ADMISSION' && Array.isArray(sentinel.accounts) && Array.isArray(d.admission) && typeof d.observedAt === 'string' && Number.isFinite(Date.parse(d.observedAt)) && Date.now()-Date.parse(d.observedAt)<600000 && Date.parse(d.observedAt)<=Date.now()+60000 ? 'READ' : 'BLOCKED';
}
export const PRODUCT_PROVIDER_IMPACT = {
  youtube:['openai','pexels','elevenlabs','recraft','flux'], reels:['openai','pexels','elevenlabs','recraft','flux'],
  // ffmpeg is compute, not a billing wallet. The mandatory worker-capacity and
  // separate Audio worker-coverage checks below remain its admission evidence.
  'audio-podcast':['elevenlabs','openai'], 'video-podcast':['elevenlabs','heygen','runpod'],
} as const;

/** Conservative base dependencies plus the configured Long Form clip provider.
 * Mirrors isLongFormAiVideoConfigured without importing the production planner/provider graph.
 * Unknown worker capacity is still rejected independently below. */
export function productProviderRequirements(product: keyof typeof PRODUCT_PROVIDER_IMPACT, flags: Pick<FeatureFlags, "longFormAiVideoEnabled" | "premiumClipsEnabled" | "videoProvider"> = getFeatureFlags()): readonly string[] {
 const base = PRODUCT_PROVIDER_IMPACT[product];
 return product === 'youtube' && flags.longFormAiVideoEnabled && flags.premiumClipsEnabled && ['veo','runway'].includes(flags.videoProvider)
  ? [...base, flags.videoProvider] : base;
}

/** A partial green account list never establishes whole-product readiness. No balances leave this function. */
export function providerReadiness(product: keyof typeof PRODUCT_PROVIDER_IMPACT, data: unknown): boolean {
 if(!data || typeof data!=='object')return false;
 const minimal=data as {version?:string;products?:Record<string,{ready?:unknown}>};
 if(minimal.version==='resource-sentinel-readiness/1')return sentinelStatus(200,data)==='READ'&&minimal.products?.[product]?.ready===true;
 const d=data as {sentinel?:{accounts?:{providers?:string[];operationalLevel?:string;balanceStatus?:string;free?:number|null}[];resources?:{resource?:string;state?:string;used?:number|null;limit?:number|null}[]};coverage?:{workers?:string}};
 const accounts=d.sentinel?.accounts||[];
 const providers=productProviderRequirements(product);
 if(!providers.every(p=>accounts.some(a=>a.providers?.includes(p)&&a.operationalLevel==='GREEN'&&a.balanceStatus==='REAL'&&typeof a.free==='number'&&Number.isFinite(a.free)&&a.free>0)))return false;
 if((product==='audio-podcast'||product==='video-podcast')&&d.coverage?.workers==='video_requests only; excludes separate Audio/Podcast workers')return false;
 return !!d.sentinel?.resources?.some(r=>r.resource==='workers'&&r.state==='VERIFIED'&&typeof r.used==='number'&&Number.isSafeInteger(r.used)&&r.used>=0&&typeof r.limit==='number'&&Number.isSafeInteger(r.limit)&&r.limit>0&&r.used<r.limit);
}

/** A trigger alone is never proof of free egress. Remote probes need an explicit transfer admission
 * (media-budget.ts, from the owner's Supabase usage snapshot); bounded local fixtures remain available. */
export function allowMediaProbe(trigger: string, localFixture: boolean, admission?: { allowed?: unknown } | null): boolean {
  if (trigger === 'fixture') return localFixture;
  return !localFixture && admission?.allowed === true;
}
