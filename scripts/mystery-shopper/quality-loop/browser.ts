import { contextResourceObservation, evaluateLevelAOperationalReadiness } from '../../../src/lib/mystery-shopper/quality-loop/production-context';
import { readOnlyInspectionLoginPath, readOnlyInspectionUrl, supportsReadOnlyInspection } from "../../../src/lib/mystery-shopper/quality-loop/readonly-inspection";
/** Reuses Mystery Shopper observation and detection. No jobStore, service role, ledger, or paid runner. */
import { findingsFrom, technicalTerms, type PageMetrics } from '../../../src/lib/mystery-shopper/live';
import { inspectCampaign320SurfaceReadOnly } from '../../../src/lib/mystery-shopper/v3/campaign-320-readonly-preflight';
import { classifyAuth } from '../../../src/lib/mystery-shopper/v3/auth-outcome';
import { allowBrowserRequest, sentinelStatus, targetOrigin, allowMediaProbe, SIGN_OUT_ACTION_ID } from '../../../src/lib/mystery-shopper/quality-loop/policy';
import { sampleMedia, mediaURL } from './media';
import { certifyCompleteMedia, isConfirmedMediaDefect, type CompleteMediaControl } from './full-media';
import { resolveInspectorBrowser } from './playback-probe';
import { accreditIsolated } from '../../../src/lib/mystery-shopper/quality-loop/accreditation';
import { fullMetadataAllowed } from '../../../src/lib/mystery-shopper/quality-loop/full-media-budget';
import { mediaTransferAdmission } from '../../../src/lib/mystery-shopper/quality-loop/media-budget';
import { classifyMediaCheckDetail } from '../../../src/lib/mystery-shopper/quality-loop/media-window-gate';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { readSentinelReadiness } from './sentinel-readiness';
import { smoke } from '../smoke';
import { PRODUCTS, type Cycle, type Check } from '../../../src/lib/mystery-shopper/quality-loop/model';
// Playwright remains a worker-only dependency, just like the existing Mystery Shopper worker.
export async function observe(env: Record<string,string|undefined>, input: Pick<Cycle,'id'|'trigger'|'runnerSha'|'url'>, stopped: () => Promise<boolean> = async () => false, history: { priorOperatorCyclesToday?: number; completeMedia?: CompleteMediaControl } = {}): Promise<Cycle> {
  const fixture=env.AQL_FIXTURE==='1', origin=targetOrigin(env.MS_TARGET_URL||'https://atomivid.vercel.app',fixture);
  // Explicit manual QA only: never add recurring queue payload/egress or admin mutations.
  const adminReadback=input.trigger==='workflow_dispatch';
  const startedAt=new Date().toISOString();const checks:Check[]=[];
  const add=(c:Check)=>checks.push(c);
  // Cycle authentication is evidence of the traversal; the request guard tracks the current session separately.
  let authenticatedDuringTraversal=false, sessionAuthenticated=false, sha:string|null=null, sentinel:Cycle['sentinel']='BLOCKED';
  const finish=():Cycle=>({...input,scope:fixture?'fixture':'authenticated-readonly',startedAt,finishedAt:new Date().toISOString(),sha,authenticated:authenticatedDuringTraversal,sentinel,checks,spendUsd:0});
  // Legacy pages may perform housekeeping during GET. Capability must be known BEFORE
  // even the anonymous smoke visits dashboard, and before any login redirect/prefetch.
  let capability:{status:number;data:unknown}={status:0,data:null};
  try { const r=await fetch(`${origin}/api/build-info`,{cache:'no-store',redirect:'error',signal:AbortSignal.timeout(15000)});capability={status:r.status,data:await r.json().catch(()=>null)}; } catch { /* Unknown never becomes permission to navigate. */ }
  if(!supportsReadOnlyInspection(capability.status,capability.data)) {
    add({id:'inspection-readonly-capability',product:'account-nav',state:'BLOCKED',severity:'P0',owner:'codex',module:'safety',detail:'Backend read-only inspection capability unavailable; no login or dashboard traversal attempted'});
    return finish();
  }
  add({id:'inspection-readonly-capability',product:'account-nav',state:'PASS',severity:'P0',owner:'codex',module:'safety',detail:'Backend advertises audited housekeeping opt-out; existing authentication and ownership remain required'});
  const anonymous=await smoke(origin);
  for(const c of anonymous.checks)add({id:`anonymous-${c.name}`,product:'account-nav',state:c.pass?'PASS':'FAIL',severity:'P1',owner:'codex',module:'permissions',detail:`${c.name}: HTTP ${c.status}`});
  if(!env.MYSTERY_SHOPPER_QA_EMAIL||!env.MYSTERY_SHOPPER_QA_PASSWORD){
    for(const product of PRODUCTS)add({id:'qa-auth',product,state:'BLOCKED',severity:'P1',owner:'codex',module:'auth',detail:'QA bindings unavailable; no login attempted'});
    return finish();
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const pw=await import(env.PLAYWRIGHT_MODULE||'playwright') as any;
  // Google Chrome (H.264/AAC) when present; Playwright's open Chromium cannot decode MP4 (#361).
  const browser=await pw.chromium.launch({headless:true,executablePath:resolveInspectorBrowser(env)});
  try {
    const context=await browser.newContext({baseURL:origin,viewport:{width:412,height:915},isMobile:true,hasTouch:true,locale:'es-MX',serviceWorkers:'block'});
    let blockedRequests=0,existingEpisodePath:string|null=null,signOutActionId:string|null=null,signOutPosts=0;
    await context.routeWebSocket('**/*',(ws:{close():void})=>ws.close());
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await context.route('**/*',async(route:any)=>{
      const r=route.request();
      const nextAction=r.method()==='POST'?(await r.headerValue('next-action').catch(()=>null)):null;
      if(!allowBrowserRequest({url:r.url(),method:r.method(),origin,authenticated:sessionAuthenticated,resourceType:r.resourceType(),adminReadback,existingEpisodePath,signOutActionId,nextAction})){blockedRequests++;return route.abort();}
      // The pinned sign-out is single use: consume it before the request leaves the browser.
      if(signOutActionId&&r.method()==='POST'&&nextAction===signOutActionId){signOutActionId=null;signOutPosts++;}
      if(r.method()==='POST'){
        // Consume the one-use pin above before awaiting the live STOP control.
        // An unavailable control cannot authorize a write; never throw from the route callback.
        let stopRequested=true;
        try{stopRequested=await stopped();}catch{/* fail closed */}
        if(stopRequested)return route.abort().catch(()=>{});
      }
      const inspected=readOnlyInspectionUrl(r.url(),origin,r.method());
      return inspected ? route.continue({url:inspected}) : route.continue();
    });
    // Kill switch is reread between products by the runner callback, never supplied by page content.
    const page=await context.newPage();page.setDefaultTimeout(10000);
    await page.goto(readOnlyInspectionLoginPath(),{waitUntil:'domcontentloaded',timeout:30000});
    await page.getByLabel('Correo electrónico').fill(env.MYSTERY_SHOPPER_QA_EMAIL);
    await page.getByLabel('Contraseña').fill(env.MYSTERY_SHOPPER_QA_PASSWORD);
    await page.getByRole('button',{name:'Iniciar sesión',exact:true}).click();
    await page.waitForURL((u:URL)=>/^\/dashboard(?:\/|$)/.test(u.pathname)||u.searchParams.has('error'),{timeout:30000}).catch(()=>{});
    const outcome=classifyAuth({hasEmail:true,hasPassword:true,finalUrl:page.url(),alertText:await page.locator('[role="alert"]').first().innerText().catch(()=>''),timedOut:false});
    sessionAuthenticated=outcome.kind==='ok';authenticatedDuringTraversal=sessionAuthenticated;
    add({id:'qa-auth',product:'account-nav',state:sessionAuthenticated?'PASS':outcome.state==='BLOCKED'?'BLOCKED':'FAIL',severity:'P1',owner:'codex',module:'auth',detail:sessionAuthenticated?'Fresh QA browser login confirmed':'QA login unsuccessful; credentials and response omitted'});
    if(!sessionAuthenticated)return finish();
    const getJSON=async(p:string)=>page.evaluate(async(p:string)=>{try{const r=await fetch(p,{cache:'no-store',signal:AbortSignal.timeout(15000)});return {status:r.status,data:await r.json().catch(()=>null)};}catch{return {status:0,data:null};}},p);
    const build=await getJSON('/api/build-info');
    if(build.status===200&&/^[a-f0-9]{40}$/.test(build.data?.sha))sha=build.data.sha;
    // Declared by the evaluated build (#360). Only an explicit 'local' allows an automatic sign-out.
    const localSignOut=build.status===200&&build.data?.signOutScope==='local';
    add({id:'deployed-sha',product:'account-nav',state:sha?'PASS':'BLOCKED',severity:'P1',owner:'codex',module:'deployment',detail:sha?'SHA returned by the evaluated application':'Evaluated application SHA unavailable; runner SHA is not production identity'});
    if(env.AQL_EXPECTED_SHA && sha!==env.AQL_EXPECTED_SHA)add({id:'deployment-sha-match',product:'account-nav',state:'FAIL',severity:'P1',owner:'codex',module:'deployment',detail:'Deployment event SHA does not match evaluated application'});
    const sent=fixture ? await getJSON('/api/command-center/resource-sentinel') : await readSentinelReadiness(env);sentinel=sentinelStatus(sent.status,sent.data);
    add({id:'sentinel-read',product:'command-center',state:sentinel==='READ'?'PASS':'BLOCKED',severity:'P1',owner:'codex',module:'sentinel',detail:sentinel==='READ'?'Existing Resource Sentinel read successfully; private balances omitted':`Sentinel HTTP ${sent.status}; ${sent.status===401||sent.status===403?'observer authorization denied':sent.status===404?'backend route absent':sent.status===200?'contract incomplete/stale':'unavailable'}; provider-dependent checks blocked`});
    if(adminReadback){
      const admin=await getJSON('/api/command-center/quality-loop');
      const readable=admin.status===200&&admin.data?.version==='quality-loop/1'&&typeof admin.data.operational==='string';
      // The QA account is deliberately not an admin. A production 403 proves the deployed gate denies it; the admin path
      // itself is then accredited only by isolated evidence for THIS deployed SHA (real gate, real local GoTrue users,
      // real panel in real Chromium). Any other status (401, 404, 5xx, unknown SHA) accredits nothing.
      // Only the app's own denial body counts: a WAF, deployment-protection or proxy 403 proves nothing about the gate.
      if(!readable&&admin.status===403&&admin.data?.error==='Access denied'){
        let evidence='';
        try{ if(env.AQL_ISOLATED_EVIDENCE) evidence=readFileSync(env.AQL_ISOLATED_EVIDENCE,'utf8').slice(0,1_000_000); }catch{ /* unreadable evidence accredits nothing */ }
        for(const r of accreditIsolated(evidence,{deployedSha:sha??'',now:Date.now(),checks:['admin-api-readback','admin-panel-390','admin-panel-1440']}))
          add({id:r.id,product:'command-center',state:r.state,severity:'P1',owner:'codex',module:r.id==='admin-api-readback'?'permissions':'admin-ui',detail:r.state==='PASS'?`Production gate denies the non-admin QA account (HTTP 403 Access denied); admin path accredited in isolation for the deployed SHA (production admin configuration itself is not observable by QA): ${r.detail}`:`Production gate denies the non-admin QA account (HTTP 403); QA privileges unchanged; isolated accreditation: ${r.detail}`});
      } else {
      add({id:'admin-api-readback',product:'command-center',state:readable?'PASS':'BLOCKED',severity:'P1',owner:'codex',module:'permissions',detail:`Manual admin GET HTTP ${admin.status}; existing QA authorization only; no roles, claims or control mutations`});
      for(const width of [390,1440]){
        let good=false;
        if(readable){
          try{
            await page.setViewportSize({width,height:900});
            const response=await page.goto('/dashboard/command-center/quality-loop',{waitUntil:'domcontentloaded',timeout:30000});
            await page.getByRole('heading',{name:'AUTONOMOUS QUALITY LOOP',exact:true}).waitFor({timeout:15000});
            await page.waitForFunction(()=>{const status=document.querySelector('section[aria-label="Estado del motor"] article p');return !!status&&status.textContent!=='Sin evidencia';},{},{timeout:15000});
            good=response?.status()===200&&await page.locator('[role="alert"]').count()===0&&await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth);
          }catch{/* Never emit authenticated DOM, identities, queue bodies or claim tokens. */}
        }
        add({id:`admin-panel-${width}`,product:'command-center',state:!readable?'BLOCKED':good?'PASS':'FAIL',severity:'P1',owner:'codex',module:'admin-ui',detail:!readable?'Admin API unavailable/forbidden; QA privileges unchanged':`Manual ${width}px panel and hydrated operational state ${good?'verified':'not verified'}; no control clicks`});
      }
      }
    }
    const selectedContext=await getJSON('/api/mystery-shopper/production-context');
    // Only operational statuses leave this process; never provider balances or private financial rows.
    for(const product of PRODUCTS){
      // Nivel A (disponibilidad operativa de solo lectura) se separa de Nivel B (admisión atómica de ejecución).
      // Una cuenta QA en reposo puede acreditar Nivel A manteniendo Nivel B estrictamente DENIED / NOT_APPLICABLE.
      const observation=contextResourceObservation(selectedContext.status===200?selectedContext.data:null,product,sha);
      const levelA=evaluateLevelAOperationalReadiness({sentinel,contextStatus:selectedContext.status,contextData:selectedContext.data,product,sha});
      const good=levelA.levelA==='READY';
      add({id:'provider-readiness',product,state:good?'PASS':'BLOCKED',severity:'P1',owner:'codex',module:'sentinel',detail:good?`Level A READY (read-only infrastructure, SHA verified, fresh); Level B ${levelA.levelB} (${levelA.reason}); paid tests remain prohibited`:`Resource evidence unverified: ${observation.reason}; no provider calls made`});
    }
    const routes=[{product:'youtube',path:'/dashboard/long-form/new'},{product:'reels',path:'/dashboard/new?formato=reel'},{product:'audio-podcast',path:'/dashboard/audio-studio'},{product:'video-podcast',path:'/dashboard/podcast'},{product:'library',path:'/dashboard'},{product:'commercial',path:'/dashboard/billing'}] as const;
    for(const viewport of [{width:412,height:915},{width:1440,height:900}]){
      await page.setViewportSize(viewport);
      for(const route of routes){
        if(await stopped())throw new Error('STOPPED');
        const product=route.product==='library'?'account-nav':route.product;
        const t=Date.now();let status:number|null=null;
        try{
          const response=await page.goto(route.path,{waitUntil:'domcontentloaded',timeout:30000});status=response?.status()??null;
          await page.locator('h1,[data-testid="podcast-wizard"]').first().waitFor({state:'visible',timeout:12000}).catch(()=>{});
          const finalPath=new URL(page.url()).pathname;
          const redirected=finalPath==='/login',denied=status===404||status===403;
          add({id:`route-${route.product}-${viewport.width}`,product,state:redirected||status===null||(status>=500)?'FAIL':denied?'BLOCKED':'PASS',severity:redirected?'P0':'P1',owner:'codex',module:'navigation',detail:`Route ${route.path.split('?')[0]}: HTTP ${status}; authenticated=${!redirected}`});
          if(redirected||denied||!status||status>=500)continue;
          const metrics=await page.evaluate(()=>{
            const controls=[...document.querySelectorAll('button,a,input,select,textarea')].filter(e=>e.getBoundingClientRect().height>0);
            return {horizontalOverflowPx:Math.max(0,document.documentElement.scrollWidth-innerWidth),smallTargets:controls.filter(e=>e.getBoundingClientRect().height<44).length,unlabeledFields:[...document.querySelectorAll('input:not([type=hidden]),textarea,select')].filter(e=>!e.getAttribute('aria-label')&&!e.getAttribute('aria-labelledby')&&!(e as HTMLInputElement).labels?.length).length,terms:document.body.innerText.slice(0,10000),progress:[...document.querySelectorAll('[role=progressbar]')].map(e=>Number(e.getAttribute('aria-valuenow')))};
          });
          const pm:PageMetrics={url:origin+route.path,viewport,horizontalOverflowPx:metrics.horizontalOverflowPx,smallTargets:metrics.smallTargets,unlabeledFields:metrics.unlabeledFields,technicalTerms:technicalTerms(metrics.terms),costVisible:/crédito|costo|presupuesto|saldo/i.test(metrics.terms),errorsVisible:[],consoleErrors:0,loadMs:Date.now()-t,httpStatus:status};
          const f=findingsFrom(route.product==='youtube'?'long-form':route.product==='library'?'library':route.product==='commercial'?'account-nav':route.product,'profesional',[pm],[],[]);
          add({id:`layout-${route.product}-${viewport.width}`,product,state:f.some(x=>x.severity==='P1'||x.severity==='P2')?'FAIL':'PASS',severity:viewport.width<500?'P1':'P2',owner:'claude',module:'ui',detail:`overflow=${pm.horizontalOverflowPx}px; unlabeled=${pm.unlabeledFields}; targets<44=${pm.smallTargets}`});
          add({id:`progress-${route.product}-${viewport.width}`,product,state:metrics.progress.length?(metrics.progress.every((n:number)=>Number.isFinite(n)&&n>=0&&n<=100)?'PASS':'FAIL'):'SKIP',severity:'P2',owner:'codex',module:'progress',detail:metrics.progress.length?'Observed progress bounds checked':'No active job shown; no generation or recovery started'});
          if(route.product==='reels'||route.product==='video-podcast'){
            const inspection=await inspectCampaign320SurfaceReadOnly(page,route.product);
            add({id:`controls-${route.product}-${viewport.width}`,product:route.product,state:inspection.observation.generationBlocked?'BLOCKED':Object.values(inspection.observation.requiredVisible).every(Boolean)?'PASS':'FAIL',severity:'P1',owner:'claude',module:'ui',detail:`Readonly controls: ${Object.entries(inspection.observation.requiredVisible).map(([name,present])=>`${name}=${present?'present':'missing'}`).join('; ')}`});
          }
          if(route.product==='audio-podcast'||route.product==='youtube')add({id:`configuration-${route.product}-${viewport.width}`,product:route.product,state:await page.locator('input,select,textarea,button').count()>0?'PASS':'FAIL',severity:'P1',owner:'claude',module:'ui',detail:'Configuration controls visible; language/voice changes that persist are reserved for isolated tests'});
          // Observe existing player/download controls without an unbounded media request.
          // Video creation screens deliberately have no completed player. The same
          // checks run on the authorized result page below, never become implicit PASS.
          if(route.product==='audio-podcast'||route.product==='video-podcast'){
            const count=await page.locator('audio[src],video[src]').count();
            add({id:`player-visible-${route.product}-${viewport.width}`,product:route.product as typeof PRODUCTS[number],state:count?'PASS':'BLOCKED',severity:'P1',owner:'codex',module:'delivery',detail:count?'Existing media element observed; no new production':'No existing player on this screen; asset search runs separately'});
          }
        }catch{add({id:`route-${route.product}-${viewport.width}-error`,product,state:'FAIL',severity:'P1',owner:'codex',module:'navigation',detail:'Navigation/observation failed; raw authenticated body omitted'});}
      }
    }
    // Result-page DOM inspection is independent of a media transfer allowance.
    // Only an explicit fixture event grants fixture payload permission; schedule
    // fixtures exercise the same no-payload boundary as production schedules.
    let usageSnapshot:unknown=null;
    try{usageSnapshot=JSON.parse(readFileSync(join(process.cwd(),'docs/budget/supabase-usage-snapshot.json'),'utf8'));}catch{/* missing snapshot admits nothing */}
    const admission=fixture?null:mediaTransferAdmission(usageSnapshot,{trigger:input.trigger,cycleId:input.id,priorOperatorCyclesToday:history.priorOperatorCyclesToday??Number.NaN},new Date());
    const mediaProbeAllowed=allowMediaProbe(input.trigger,fixture,admission);
    const completeMode=!fixture && !!history.completeMedia && sha===input.runnerSha && !!sha && fullMetadataAllowed(usageSnapshot,{trigger:input.trigger,cycleId:input.id,priorOperatorCyclesToday:history.priorOperatorCyclesToday??Number.NaN},new Date());
    let mediaBytesRead=0;const sampledAssets=new Map<string,string>();
    // One bounded sample per product per eligible cycle; no provider or SDK request.
    for(const product of PRODUCTS){
      if(await stopped())throw new Error('STOPPED');
      if(!mediaProbeAllowed&&!completeMode){
        for(const id of ['download-sample','playback-sample','full-file-integrity'])add({id,product,state:'BLOCKED',severity:'P1',owner:'codex',module:'delivery',detail:`Production media payload read not executed: transfer admission ${admission?.reason??'FIXTURE_ONLY'}; isolated fixtures remain available`});
        if(product!=='youtube'&&product!=='reels')continue;
      }
      let assetPage=product==='audio-podcast'?'/dashboard/audio-studio':product==='video-podcast'?'/dashboard/podcast':null;
      if(!assetPage){
        await page.goto('/dashboard',{waitUntil:'domcontentloaded'});
        // Structural picker (badge + preview aspect), not topic/style text. Serialized into the page; see pickExistingVideoHref.
        assetPage=await page.evaluate(new Function('product',`return (${pickExistingVideoHref.toString()})(document,product);`) as (product:string)=>string|null,product);
      }
      if(!assetPage){
        if(product==='youtube'||product==='reels')checks.push(...await existingResultPlayerChecks(null,origin,product,stopped));
        add({id:'existing-asset',product,state:'BLOCKED',severity:'P1',owner:'codex',module:'delivery',detail:'No existing QA asset for this product; never manufactured'});continue;
      }
      try{
        await page.goto(assetPage,{waitUntil:'domcontentloaded'});
        if(product==='youtube'||product==='reels')checks.push(...await existingResultPlayerChecks(page,origin,product,stopped));
        // Complete-cache mode permits bounded owner metadata + HEAD only. A missing/changed
        // certificate still needs a separate CAS payload admission; normal slots cannot grant it.
        if(!mediaProbeAllowed&&!completeMode)continue;
        let src:string|null;
        if(product==='video-podcast'){
          const found=await existingVideoEpisodeSource(page,origin,sha===input.runnerSha,stopped,path=>{existingEpisodePath=path;});
          if(!found.src){add({id:'existing-asset',product,state:'BLOCKED',severity:'P1',owner:'codex',module:'delivery',detail:`Existing episode inspection ${found.reason}; no archive, generation or retry requested`});continue;}
          src=found.src;
        }else src=await page.locator(product==='audio-podcast'?'audio[src]':'video[controls][src]').first().getAttribute('src',{timeout:5000});
        if(!src)throw new Error('NO_MEDIA');
        if(product==='youtube'||product==='reels'){
          const cls=await page.locator('video[controls][src]').first().getAttribute('class');
          if(!resultPlayerMatchesProduct(cls,product)){add({id:'existing-asset',product,state:'BLOCKED',severity:'P1',owner:'codex',module:'delivery',detail:'Result player aspect does not match this product; not sampled'});continue;}
        }
        // Two products must never be accredited by the same delivered file (or the same result page).
        const assetKey=mediaAssetKey(src,origin,assetPage);
        const reused=sampledAssets.get(assetKey);
        if(reused){add({id:'existing-asset',product,state:'BLOCKED',severity:'P1',owner:'codex',module:'delivery',detail:`Picker resolved the same asset already sampled for ${reused}; not read again, not accredited twice`});continue;}
        sampledAssets.set(assetKey,product);
        const cookie=(await context.cookies(origin)).map((c:{name:string,value:string})=>`${c.name}=${c.value}`).join('; ');
        if(completeMode && history.completeMedia && sha){
          try{
            const proof=await certifyCompleteMedia(src,origin,cookie,product,sha,page,history.completeMedia,stopped);
            mediaBytesRead+=proof.bytesRead;
            const c=proof.certificate;
            const dlDetail=`Complete object ${proof.reused?'receipt revalidated by strong ETag + exact length':'read'}; bytes=${c.bytes}; cycle transferred=${mediaBytesRead}; private source omitted`;
            const pbDetail=c.browserPlayed?`Browser playback of COMPLETE bytes confirmed${proof.reused?' by prior receipt bound to unchanged object version':''}`:'Complete file decoded offline but actual browser playback did not advance';
            const ffDetail=`complete-media/1; SHA256=${c.sha256}; bytes=${c.bytes}; object=${c.objectId}; verifiedAt=${c.verifiedAt}; sourceSha=${c.servedSha}; full audio/video decode; duration=${c.durationSeconds}s; ${proof.reused?'cached proof bound to same strong ETag and size':'all bytes read this cycle'}; no original-render hash attested; narrative/lip-sync not certified`;
            add({id:'download-sample',product,state:'PASS',severity:'P1',owner:'codex',module:'delivery',detail:`${dlDetail}; certStatus=${classifyMediaCheckDetail('PASS',dlDetail)}`});
            add({id:'playback-sample',product,state:c.browserPlayed?'PASS':'FAIL',severity:'P1',owner:'codex',module:'delivery',detail:`${pbDetail}; certStatus=${classifyMediaCheckDetail(c.browserPlayed?'PASS':'FAIL',pbDetail)}`});
            add({id:'full-file-integrity',product,state:'PASS',severity:'P1',owner:'codex',module:'delivery',detail:`${ffDetail}; certStatus=${classifyMediaCheckDetail('PASS',ffDetail)}`});
          }catch(error){
            if(error instanceof Error&&error.message==='STOPPED')throw error;
            const reason=error instanceof Error&&/^MEDIA_[A-Z_]+$/.test(error.message)?error.message:'MEDIA_COMPLETE_VERIFICATION_UNAVAILABLE';
            for(const id of ['download-sample','playback-sample','full-file-integrity'])add({id,product,state:id==='full-file-integrity'&&isConfirmedMediaDefect(reason)?'FAIL':'BLOCKED',severity:'P1',owner:'codex',module:'delivery',detail:`Complete verification not accredited: ${reason}; no partial-to-full inference or automatic paid retry`});
          }
          continue;
        }
        const sample=await sampleMedia(src,origin,cookie);mediaBytesRead+=sample.bytes;
        add({id:'download-sample',product,state:'PASS',severity:'P1',owner:'codex',module:'delivery',detail:`Existing authorized asset GET sample: ${sample.bytes} bytes of ${sample.totalBytes??'unknown'}; cycle media bytes so far ${mediaBytesRead}; signed URL/private name omitted`});
        const playable=await page.evaluate(async({base64,mime}:{base64:string,mime:string})=>{
          const bytes=Uint8Array.from(atob(base64),c=>c.charCodeAt(0));const url=URL.createObjectURL(new Blob([bytes],{type:mime}));const media=document.createElement(mime.startsWith('audio')?'audio':'video');media.muted=true;media.src=url;
          const result=await new Promise<boolean>(resolve=>{const timer=setTimeout(()=>resolve(media.currentTime>0),3000);media.onloadeddata=()=>void media.play().catch(()=>{});media.ontimeupdate=()=>{if(media.currentTime>0){clearTimeout(timer);resolve(true);}};media.onerror=()=>{clearTimeout(timer);resolve(false);};});media.pause();media.removeAttribute('src');URL.revokeObjectURL(url);return result;
        },{base64:sample.base64,mime:sample.mime});
        add({id:'playback-sample',product,state:playable?'PASS':'BLOCKED',severity:'P1',owner:'codex',module:'delivery',detail:playable?'Browser decoded/played the bounded sample':'Sample insufficient to establish playback; full file not downloaded automatically'});
        add({id:'full-file-integrity',product,state:'BLOCKED',severity:'P1',owner:'codex',module:'delivery',detail:`Full file not read (${sample.totalBytes??'unknown'} bytes; bounded sample is ${sample.bytes}); full decode and content/lip-sync quality require isolated acceptance; a sample does not certify them`});
      }catch(error){if(error instanceof Error&&error.message==='STOPPED')throw error;add({id:'existing-asset',product,state:'BLOCKED',severity:'P1',owner:'codex',module:'delivery',detail:'Existing asset unavailable or not authorized for bounded read; no generation/retry'});}
    }
    // Failed selection, mismatched format or a duplicate asset must not silently omit an acceptance check.
    for(const product of PRODUCTS)for(const id of ['download-sample','playback-sample','full-file-integrity']){
      if(!checks.some(c=>c.product===product&&c.id===id))add({id,product,state:'BLOCKED',severity:'P1',owner:'codex',module:'delivery',detail:'No distinct authorized existing asset verified for this product; no multimedia check omitted'});
    }
    // Even when a recurring cycle forbids payload inspection or navigation failed,
    // preserve both acceptance checks as BLOCKED instead of silently omitting them.
    for(const product of ['youtube','reels'] as const){
      if(![412,1440].every(width=>checks.some(c=>c.id===`player-visible-${product}-${width}`&&c.product===product))){
        const missing=(await existingResultPlayerChecks(null,origin,product,stopped)).filter(c=>!checks.some(old=>old.id===c.id&&old.product===product));
        checks.push(...missing);
      }
    }
    // Mutating flows never run in production. They are accredited only by isolated evidence produced for THIS
    // deployed SHA (#363); missing, stale, foreign-SHA or incomplete evidence stays BLOCKED, never SKIP.
    let isolatedEvidence='';
    try{ if(env.AQL_ISOLATED_EVIDENCE) isolatedEvidence=readFileSync(env.AQL_ISOLATED_EVIDENCE,'utf8').slice(0,1_000_000); }catch{ /* unreadable evidence accredits nothing */ }
    for(const r of accreditIsolated(isolatedEvidence,{deployedSha:sha??'',now:Date.now(),checks:['registration-confirmation','auth-recovery-primitives','auth-recovery-app','auth-recovery-app-fallback','checkout-test','subscription-mutation','job-recovery']}))
      add({id:r.id,product:r.id==='checkout-test'||r.id==='subscription-mutation'?'commercial':'account-nav',state:r.state,severity:'P1',owner:'codex',module:'isolated-fixture',detail:r.state==='PASS'?`Isolated acceptance for the deployed SHA (no production mutation): ${r.detail}`:`Mutating flow restricted to isolated environment; production run does not execute it; isolated accreditation: ${r.detail}`});
    // Last authenticated step: end this QA session through the real «Cerrar sesión» control
    // and prove the session is gone. The final public build fence follows this observation.
    const signOut=await (async():Promise<Pick<Check,'state'|'detail'>>=>{
      if(await stopped())throw new Error('STOPPED');
      // Global QA sign-out remains operator-only even with the shared queued job mutex.
      // Native queue evidence does not establish external or legacy-session quiescence;
      // automatic cycles keep this gate BLOCKED and leave the shared QA session intact.
      // A GLOBAL sign-out would end every QA session, so automatic cycles stay BLOCKED unless the evaluated build
      // declares local scope (#360): then only this cycle's own fresh session ends and other sessions remain.
      if(input.trigger!=='workflow_dispatch'&&input.trigger!=='fixture'&&!localSignOut)return {state:'BLOCKED',detail:'Evaluated build does not declare local sign-out; automatic cycles do not end the shared QA session'};
      try{
        await page.goto('/dashboard',{waitUntil:'load',timeout:30000});
        const button=page.locator('form button[aria-label="Cerrar sesión"]');
        if(await button.count()!==1)return {state:'BLOCKED',detail:'Sign-out control not found exactly once; no write attempted'};
        // Only a bare Server Action (no bound arguments) is pinned; its id is the form's single $ACTION_ID_ field.
        const ids:string[]=await button.evaluate((b:HTMLButtonElement)=>[...(b.form?.querySelectorAll('input[type=hidden]')??[])].map(i=>(i as HTMLInputElement).name).filter(n=>n.startsWith('$ACTION_')));
        const id=ids.length===1&&ids[0].startsWith('$ACTION_ID_')?ids[0].slice('$ACTION_ID_'.length):null;
        if(!id||!SIGN_OUT_ACTION_ID.test(id))return {state:'BLOCKED',detail:'Sign-out Server Action could not be pinned; no write attempted'};
        signOutActionId=id;
        await button.click();
        if(await stopped())throw new Error('STOPPED');
        await page.waitForURL((u:URL)=>u.pathname==='/login',{timeout:30000}).catch(()=>{});
        signOutActionId=null;
        if(signOutPosts!==1)return {state:'FAIL',detail:`Expected exactly one pinned sign-out request, observed ${signOutPosts}`};
        const landed=new URL(page.url()).pathname==='/login';
        // A fresh protected navigation must no longer be served to this browser.
        await page.goto('/dashboard',{waitUntil:'domcontentloaded',timeout:30000});
        const denied=new URL(page.url()).pathname==='/login';
        const authCookies=(await context.cookies(origin)).filter((c:{name:string,value:string})=>/^sb-.*-auth-token/.test(c.name)&&c.value).length;
        sessionAuthenticated=!denied;
        return denied&&landed&&authCookies===0
          ?{state:'PASS',detail:`Real sign-out control ended this QA session (${localSignOut?'local scope declared by the build':'operator inspection'}): redirected to /login, protected route denied afterwards, no auth cookie left`}
          :{state:'FAIL',detail:`Sign-out incomplete: login redirect=${landed}; protected route denied=${denied}; auth cookies left=${authCookies}`};
      }catch(error){if(error instanceof Error&&error.message==='STOPPED')throw error;signOutActionId=null;return {state:'BLOCKED',detail:'Sign-out observation failed; session state not asserted'};}
    })();
    add({id:'logout-action',product:'account-nav',severity:signOut.state==='FAIL'?'P0':'P1',owner:'claude',module:'auth',...signOut});
    // Session teardown is part of the traversal; a deployment during it must fence every revalidation.
    const finalBuild=await getJSON('/api/build-info');
    const stable=sha!==null&&finalBuild.status===200&&finalBuild.data?.sha===sha;
    add({id:'deployment-sha-stability',product:'account-nav',state:stable?'PASS':'BLOCKED',severity:'P1',owner:'codex',module:'deployment',detail:stable?'Application SHA stable before and after the traversal':'Unknown or changing deployment; no defect can be revalidated from mixed builds'});
    if(!stable)sha=null;
    add({id:'read-only-boundary',product:'account-nav',state:'PASS',severity:'P0',owner:'codex',module:'safety',detail:`Default-deny request guard active; ${blockedRequests} requests blocked; zero generation/checkout dispatches; ${signOutPosts} pinned QA sign-out; audited dashboard/result housekeeping opt-out requested`});
    // No screenshots, DOM dumps, emails, media URLs, financial values or cookies are emitted.
  }finally{await browser.close();}
  return finish();
}

/** Identity of a delivered file: storage object path (signature/query dropped) or the same-origin route. */
export function mediaAssetKey(src:string,origin:string,page?:string|null):string {
  try{const u=mediaURL(src,origin);const m=/^\/storage\/v1\/object\/(?:sign|public)\/(.+)$/.exec(u.pathname);return m?`object:${decodeURIComponent(m[1])}`:`route:${u.pathname}`;}
  catch{return `page:${page??src}`;}
}

/** YouTube Long Form is landscape; a Reel is portrait. Used after navigation so a wrong card is not sampled. */
export function resultPlayerMatchesProduct(className:string|null,product:string):boolean {
  const cls=new Set((className??'').split(/\s+/).filter(Boolean));
  if(product==='youtube')return cls.has('aspect-16/9');
  if(product==='reels')return cls.has('aspect-9/16');
  return true;
}

/**
 * Pick a completed owner card for youtube (Documental badge + 16:9 preview) or reels (no mode badge + 9:16 preview).
 * Topic/style text is ignored: a Reel titled "Documental …" must not be taken as Long Form. Runs in the page via toString().
 */
export function pickExistingVideoHref(root:ParentNode,product:string):string|null {
  // Contrato semántico estable (ProjectCard.tsx): desacoplado de clases CSS y traducciones.
  const semanticCards=Array.from(root.querySelectorAll('[data-testid="project-card"][data-product]'));
  const semanticHit=semanticCards.find((card)=>{
    const p=card.getAttribute('data-product');
    const ratio=card.getAttribute('data-aspect-ratio');
    const state=card.getAttribute('data-delivery-state');
    if(state!=='delivered')return false;
    if(product==='youtube')return p==='youtube'&&ratio==='16:9';
    return p==='reels'&&ratio==='9:16';
  });
  if(semanticHit){
    const link=semanticHit.querySelector('a[href^="/dashboard/videos/"]');
    if(link)return link.getAttribute('href');
  }
  // Fallback compatible con tarjetas heredadas (RequestCard).
  const links=Array.from(root.querySelectorAll('a[href^="/dashboard/videos/"]'));
  const hit=links.find((a)=>{
    const card=a.closest('div.rounded-lg');
    if(!card)return false;
    const preview=card.querySelector('video[src]');
    if(!preview)return false;
    const badges=Array.from(card.querySelectorAll('span.rounded-full')).map((b)=>(b.textContent||'').trim());
    const documental=badges.includes('Documental');
    const avatar=badges.includes('Avatar');
    if(product==='youtube')return documental&&preview.classList.contains('aspect-16/9');
    return !documental&&!avatar&&preview.classList.contains('aspect-9/16');
  });
  return hit?hit.getAttribute('href'):null;
}

/** Only closed diagnostic codes may enter public checks; never echo server payloads. */
export function readinessBlockerDetail(data:unknown,product:typeof PRODUCTS[number]):string {
  const allowed=new Set(['OBSERVATION_MISSING','BALANCE_UNKNOWN','BALANCE_STALE','BALANCE_ESTIMATED','FREE_CAPACITY_UNKNOWN','FREE_CAPACITY_NOT_POSITIVE','CROSS_PRODUCT_LEDGER_UNVERIFIED','ADMISSION_UNVERIFIED_OR_REFUSED','WORKER_CAPACITY_UNVERIFIED_OR_UNAVAILABLE','WORKER_COVERAGE_UNVERIFIED']);
  const d=data as {version?:unknown;products?:Partial<Record<typeof PRODUCTS[number],{blockers?:unknown}>>}|null;
  const values=d?.version==='resource-sentinel-readiness/1'?d.products?.[product]?.blockers:null;
  const codes=Array.isArray(values)?[...new Set(values.filter((v):v is string=>typeof v==='string'&&allowed.has(v)))].sort():[];
  return codes.length?codes.join(', '):'RESOURCE_OR_CROSS_PRODUCT_COVERAGE_UNVERIFIED';
}

/** Inspect the delivered player on an owner result page, not a creation page or cover video.
 * DOM/viewport observation only: no play, provider call, payload read or app mutation. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function existingResultPlayerChecks(page:any|null,origin:string,product:'youtube'|'reels',stopped:()=>Promise<boolean>):Promise<Check[]> {
  const checks:Check[]=[];
  for(const viewport of [{width:412,height:915},{width:1440,height:900}]){
    if(await stopped())throw new Error('STOPPED');
    let good=false;
    if(page){
      try{
        const current=new URL(page.url());
        if(current.origin===origin&&/^\/dashboard\/videos\/[a-zA-Z0-9_-]+$/.test(current.pathname)){
          await page.setViewportSize(viewport);
          const player=page.locator('video[controls][src]').first();
          const src=await player.getAttribute('src',{timeout:5000});
          const cls=await player.getAttribute('class');
          good=!!src&&!!mediaURL(src,origin)&&resultPlayerMatchesProduct(cls,product)&&await player.isVisible();
        }
      }catch{/* Missing, hidden or unauthorized media remains unverified; omit private DOM/URLs. */}
    }
    checks.push({id:`player-visible-${product}-${viewport.width}`,product,state:good?'PASS':'BLOCKED',severity:'P1',owner:'codex',module:'delivery',detail:good?'Visible delivered player on existing owner result page; no media payload read':'Existing authorized result player unavailable; creation screen or background video is not delivery evidence'});
  }
  return checks;
}

/** Existing owner cards only, bounded metadata and local "Ver episodio" click. Never unarchives.
 * Caller permits this only for an authorized manual media probe (or isolated fixture).
 * A matched runner/app SHA prevents a new GET capability being used against different backend code.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function existingVideoEpisodeSource(page:any,origin:string,matchedBuild:boolean,stopped:()=>Promise<boolean>,pin:(path:string|null)=>void):Promise<{src:string|null;reason:string}> {
  let reason='NO_READY_VIDEO_IN_BOUNDED_SEARCH',examined=0;const seen=new Set<string>();
  const stop=async()=>{if(await stopped())throw new Error('STOPPED');};
  try {
    if(!matchedBuild)return {src:null,reason:'DEPLOYMENT_UNVERIFIED'};
    for(const view of ['/dashboard/podcast','/dashboard/podcast?vista=archivados#episodios']){
      await stop();pin(null);await page.goto(new URL(view,origin).href,{waitUntil:'domcontentloaded',timeout:30000});
      const candidates:string[]=await page.evaluate(()=>[...document.querySelectorAll<HTMLElement>('li[data-testid^="studio-episode-"]')]
        .map(card=>({id:card.dataset.testid?.slice('studio-episode-'.length)||'',hint:/\bListo\b/i.test(card.textContent||'')}))
        .filter(c=>/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(c.id))
        .sort((a,b)=>Number(b.hint)-Number(a.hint)).map(c=>c.id));
      // Always leave room for archived QA productions instead of consuming the budget on active drafts.
      for(const id of (view.includes('vista=archivados')?candidates:candidates.slice(0,1))){
        if(seen.has(id))continue;if(examined>=3)return {src:null,reason};seen.add(id);examined++;
        await stop();const path=`/api/podcast/v3/${id}`;pin(path);
        try {
          const metadata=await page.evaluate(async({path,id}:{path:string;id:string})=>{
            try {const r=await fetch(path,{cache:'no-store',redirect:'error',signal:AbortSignal.timeout(10000)});const reader=r.body?.getReader();if(!reader)return {status:0,ready:false};let count=0;const parts:Uint8Array[]=[];
              try{while(true){const p=await reader.read();if(p.done)break;if(p.value){count+=p.value.length;if(count>65536)return {status:0,ready:false};parts.push(p.value);}}}finally{await reader.cancel();}
              const joined=new Uint8Array(count);let offset=0;for(const p of parts){joined.set(p,offset);offset+=p.length;}const d=JSON.parse(new TextDecoder().decode(joined));
              return {status:r.status,ready:r.status===200&&d?.episode?.id===id&&d?.episode?.status==='ready'&&d?.episode?.output==='video'&&typeof d?.video_url==='string'&&d.video_url.length>0};
            }catch{return {status:0,ready:false};}
          },{path,id});
          if(!metadata.ready){reason=metadata.status===403?'ACCESS_DENIED':metadata.status===404?'NOT_FOUND':metadata.status===200?'NOT_READY_VIDEO':'METADATA_UNAVAILABLE';continue;}
          await stop();const card=page.getByTestId(`studio-episode-${id}`),open=card.getByTestId(`studio-abrir-${id}`);
          if(await open.count())await open.click();else await page.reload({waitUntil:'domcontentloaded',timeout:30000});
          const selected=page.getByTestId(`studio-episode-${id}`),player=selected.getByTestId('studio-player');
          await player.waitFor({state:'attached',timeout:5000});await stop();
          const src=await player.getAttribute('src'),href=await selected.getByTestId('studio-download-mp4').getAttribute('href');
          if(!src||src!==href){reason='PLAYER_DOWNLOAD_MISMATCH';continue;}
          mediaURL(src,origin);return {src,reason:'OWNER_READY_VIDEO_OPENED_READ_ONLY'};
        }finally{pin(null);}
      }
    }
    return {src:null,reason};
  }finally{pin(null);}
}
