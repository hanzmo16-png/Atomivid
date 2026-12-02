import type { JobSupplyDemand } from "../../supply/job";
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
  if(u.pathname==='/api/mystery-shopper/production-context')return input.authenticated&&input.method==='GET'&&input.resourceType==='fetch'&&!u.search&&!u.hash;
  if(/^\/api\//.test(u.pathname))return /^\/api\/(build-info|audio-studio\/voices|podcast\/v3|command-center\/resource-sentinel)$/.test(u.pathname);
  if(/\/auth\/|\/logout|\/signout|\/retry|\/render|\/generate|\/checkout/.test(u.pathname))return false;
  return !['media','websocket','eventsource'].includes(input.resourceType);
}
export function sentinelStatus(status: number, data: unknown, now = Date.now()): 'READ' | 'BLOCKED' {
  if(status!==200 || !data || typeof data!=='object')return 'BLOCKED';
  const d=data as Record<string,unknown>;
  if(d.version === 'resource-sentinel-readiness/1') {
    const age=now-Date.parse(String(d.observedAt));
    const products=d.products as Record<string, {ready?:unknown;reason?:unknown}>|undefined;
    return d.scope==='READ_ONLY_NOT_ATOMIC_ADMISSION' && Number.isFinite(age) && age>=0 && age<=300000
      && !!products && Object.keys(PRODUCT_PROVIDER_IMPACT).every(p=>typeof products[p]?.ready==='boolean' && typeof products[p]?.reason==='string') ? 'READ' : 'BLOCKED';
  }
  // Versioned Resource Sentinel backend contract; unknown remains unknown.
  const sentinel = d.sentinel as { accounts?: unknown[]; accountingScope?: string } | undefined;
  return sentinel?.accountingScope === 'READ_ONLY_NOT_ATOMIC_ADMISSION' && Array.isArray(sentinel.accounts) && Array.isArray(d.admission) && typeof d.observedAt === 'string' && Number.isFinite(Date.parse(d.observedAt)) && now-Date.parse(d.observedAt)<600000 && Date.parse(d.observedAt)<=now+60000 ? 'READ' : 'BLOCKED';
}
export const PRODUCT_PROVIDER_IMPACT = {
  // Base capability inventory, NOT the footprint of an individual production.
  // Scripts use Anthropic; OpenAI here is an image option.
  youtube:['anthropic','openai','pexels','elevenlabs','recraft','flux'], reels:['anthropic','openai','pexels','elevenlabs','recraft','flux'],
  // ffmpeg is compute, not a billing wallet. The mandatory worker-capacity and
  // separate Audio worker-coverage checks below remain its admission evidence.
  'audio-podcast':['elevenlabs','anthropic'], 'video-podcast':['elevenlabs','heygen','recraft'],
} as const;

/** Read-only dependency evidence from the EXISTING job supply-demand contract.
 * No reservations, rates, balances or provider calls. Missing/empty plans stay UNKNOWN.
 * A catalog is never an AND/OR substitute for the providers actually selected by a job. */
export function recordedProviderFootprint(product: keyof typeof PRODUCT_PROVIDER_IMPACT, demands: unknown):
 { state: 'KNOWN'; providers: readonly string[] } | { state: 'UNKNOWN'; providers: readonly []; reason: string } {
 const unknown = (reason: string) => ({ state: 'UNKNOWN' as const, providers: [] as const, reason });
 if (!Array.isArray(demands) || !demands.length || demands.length > 64) return unknown('PRODUCTION_DEMANDS_MISSING');
 const optional = product === 'youtube' || product === 'reels' ? ['beatoven', 'veo', 'runway'] : product === 'video-podcast' ? ['anthropic'] : [];
 const allowed = new Set<string>([...PRODUCT_PROVIDER_IMPACT[product], ...optional]);
 for (const raw of demands) {
  if (!raw || typeof raw !== 'object') return unknown('PRODUCTION_DEMANDS_INVALID');
  const d = raw as Partial<JobSupplyDemand>;
  if (typeof d.provider !== 'string' || !allowed.has(d.provider) || !['usd', 'character'].includes(d.unit ?? '')
   || typeof d.units !== 'number' || !Number.isFinite(d.units) || d.units <= 0
   || typeof d.usd !== 'number' || !Number.isFinite(d.usd) || d.usd < 0
   || (d.calls !== undefined && (!Number.isSafeInteger(d.calls) || d.calls <= 0))) return unknown('PRODUCTION_DEMANDS_INVALID');
 }
 const providers = [...new Set((demands as JobSupplyDemand[]).map(d => d.provider))].sort();
 if ((product === 'youtube' || product === 'reels') && providers.filter(p => ['openai', 'recraft', 'flux'].includes(p)).length > 1)
  return unknown('CONFLICTING_PINNED_IMAGE_PROVIDERS');
 if (providers.includes('veo') && providers.includes('runway')) return unknown('CONFLICTING_PINNED_VIDEO_PROVIDERS');
 return { state: 'KNOWN', providers };
}

/** Unscoped calls retain conservative capability coverage. A concrete job MUST pass its
 * persisted supply demands to avoid requiring unused image/clip/avatar alternatives.
 * This remains observation only and never replaces ensureJobSupplyReady / the paid-call gate. */
export function productProviderRequirements(product: keyof typeof PRODUCT_PROVIDER_IMPACT, flags: Pick<FeatureFlags, "longFormAiVideoEnabled" | "premiumClipsEnabled" | "videoProvider"> = getFeatureFlags(), demands?: unknown): readonly string[] {
 if (demands !== undefined) {
  const footprint = recordedProviderFootprint(product, demands);
  if (footprint.state !== 'KNOWN') throw new Error('PRODUCTION_DEMANDS_UNVERIFIED');
  const clip = footprint.providers.find(p => p === 'veo' || p === 'runway');
  if (clip && (!flags.premiumClipsEnabled || flags.videoProvider !== clip || (product === 'youtube' && !flags.longFormAiVideoEnabled))) throw new Error('PRODUCTION_DEMANDS_UNVERIFIED');
  return footprint.providers;
 }
 const base: readonly string[] = product === 'video-podcast' && process.env.PODCAST_V3_LLM === '1'
  ? [...PRODUCT_PROVIDER_IMPACT[product], 'anthropic'] : PRODUCT_PROVIDER_IMPACT[product];
 return product === 'youtube' && flags.longFormAiVideoEnabled && flags.premiumClipsEnabled && ['veo','runway'].includes(flags.videoProvider)
  ? [...base, flags.videoProvider] : base;
}

/** A partial green account list never establishes whole-product readiness. No balances leave this function. */
export function providerReadiness(product: keyof typeof PRODUCT_PROVIDER_IMPACT, data: unknown, demands?: unknown): boolean {
 if(!data || typeof data!=='object')return false;
 const minimal=data as {version?:string;products?:Record<string,{ready?:unknown}>};
 if(minimal.version==='resource-sentinel-readiness/1')return demands===undefined&&sentinelStatus(200,data)==='READ'&&minimal.products?.[product]?.ready===true;
 const d=data as {sentinel?:{accounts?:{providers?:string[];operationalLevel?:string;balanceStatus?:string;free?:number|null}[];resources?:{resource?:string;state?:string;used?:number|null;limit?:number|null}[]};coverage?:{workers?:string}};
 const accounts=d.sentinel?.accounts||[];
 let providers: readonly string[];
 try { providers=productProviderRequirements(product, undefined, demands); } catch { return false; }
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

/** Inspector contract: a global catalog is neither a selected plan nor proof of its failure.
 * UNKNOWN never grants admission. Actual demands must come from a trusted persisted attempt;
 * DOM labels, a runner's flags and wallet availability cannot select providers for a job.
 * The existing broad Sentinel projection remains untouched and remains conservative. */
export function productionProviderObservation(product: keyof typeof PRODUCT_PROVIDER_IMPACT, data: unknown, demands?: unknown):
 { state: 'READY' | 'BLOCKED' | 'UNKNOWN'; reason: 'VERIFIED_RECORDED_DEMANDS_ONLY' | 'RECORDED_RESOURCE_UNVERIFIED' | 'PRODUCTION_PLAN_UNVERIFIED' } {
 const footprint = recordedProviderFootprint(product, demands);
 if (footprint.state !== 'KNOWN') return { state: 'UNKNOWN', reason: 'PRODUCTION_PLAN_UNVERIFIED' };
 return providerReadiness(product, data, demands)
  ? { state: 'READY', reason: 'VERIFIED_RECORDED_DEMANDS_ONLY' }
  : { state: 'BLOCKED', reason: 'RECORDED_RESOURCE_UNVERIFIED' };
}
