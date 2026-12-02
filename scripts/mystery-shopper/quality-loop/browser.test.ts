/** Controlled local server + real Chromium. Not a production/checkout/provider certification. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ISOLATED_CHECKS } from '../../../src/lib/mystery-shopper/quality-loop/accreditation';
import { observe, existingVideoEpisodeSource, existingResultPlayerChecks, readinessBlockerDetail, mediaAssetKey, pickExistingVideoHref, resultPlayerMatchesProduct } from './browser';
import { allowBrowserRequest } from '../../../src/lib/mystery-shopper/quality-loop/policy';
import { initialQueue, claimCycle, finishCycle, claimDefect, transition, type Cycle } from '../../../src/lib/mystery-shopper/quality-loop/model';
import { sampleMedia, mediaURL } from './media';
import { safeRedirectTarget } from '../../../src/lib/auth/errors';
import { runPageMaintenance } from '../../../src/lib/mystery-shopper/quality-loop/readonly-inspection';
const sha='a'.repeat(40);
test('public readiness details include only closed diagnostic codes, never arbitrary server data',()=>{
 const data={version:'resource-sentinel-readiness/1',products:{youtube:{blockers:['BALANCE_STALE','SECRET balance=123 https://private.example','BALANCE_STALE',123,{},'WORKER_COVERAGE_UNVERIFIED']}}};
 assert.equal(readinessBlockerDetail(data,'youtube'),'BALANCE_STALE, WORKER_COVERAGE_UNVERIFIED');
 assert.equal(readinessBlockerDetail(data,'reels'),'RESOURCE_OR_CROSS_PRODUCT_COVERAGE_UNVERIFIED');
 for(const d of [null,{}, {version:'old',products:data.products}])assert.equal(readinessBlockerDetail(d,'youtube'),'RESOURCE_OR_CROSS_PRODUCT_COVERAGE_UNVERIFIED');
});
test('real Chromium: four products, controlled defect detected then corrected/revalidated, no mutating request beyond login',async()=>{
 let broken=true,otherWrites=0,logins=0,housekeeping=0,optOuts=0;const loginTargets:string[]=[];
 const realFetch=globalThis.fetch;let syntheticSamples=0;
 globalThis.fetch=async(input,init)=>{
  const url=new URL(String(input));
  if(url.hostname==='fixture.supabase.co'){syntheticSamples++;return new Response(new Uint8Array([0,1,2]),{status:206,headers:{'content-type':'video/mp4'}});}
  assert.equal(url.hostname,'127.0.0.1','controlled fixture never contacts an external provider');
  return realFetch(input,init);
 };
 const server=createServer(async(req,res)=>{
  const p=new URL(req.url!,'http://localhost').pathname;
  if(req.method==='POST'){
   if(p==='/login'){
    logins++;let body='';for await(const chunk of req)body+=String(chunk);
    const target=safeRedirectTarget(new URLSearchParams(body).get('redirectedFrom'))??'/dashboard';loginTargets.push(target);
    // Model a Server Action rendering the target before the browser can intercept its redirect GET.
    await runPageMaintenance(new URL(target,'http://localhost').searchParams.get('inspection'),async()=>{housekeeping++;});
    res.writeHead(303,{'Set-Cookie':'qa=1; Path=/','Location':target});return res.end();
   }
   otherWrites++;res.writeHead(500);return res.end();
  }
  if(p==='/api/build-info'){res.setHeader('content-type','application/json');return res.end(JSON.stringify({sha,readOnlyInspectionVersion:1}));}
  if(p==='/api/command-center/resource-sentinel'){
   if(broken){res.writeHead(404,{'content-type':'text/html'});return res.end('<h1>Not Found</h1>');}
   res.setHeader('content-type','application/json');return res.end(JSON.stringify({observedAt:new Date().toISOString(),sentinel:{accountingScope:'READ_ONLY_NOT_ATOMIC_ADMISSION',accounts:[]},admission:[]}));
  }
  if(p==='/api/admin/mystery-shopper'){res.writeHead(401);return res.end('{}');}
  if(p.startsWith('/dashboard')&&!req.headers.cookie?.includes('qa=1')){res.writeHead(307,{location:'/login'});return res.end();}
  if(p==='/dashboard'||/^\/dashboard\/videos\/[^/]+$/.test(p)){
   if(new URL(req.url!,'http://localhost').searchParams.get('inspection')==='read-only')optOuts++;else housekeeping++;
  }
  res.setHeader('content-type','text/html; charset=utf-8');
  if(p==='/login'){
   const target=new URL(req.url!,'http://localhost').searchParams.get('redirectedFrom');
   const hidden=target?'<input type="hidden" name="redirectedFrom" value="'+target.replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;')+'">':'';
   return res.end('<form method="POST" action="/login">'+hidden+'<label>Correo electrónico<input name="email"></label><label>Contraseña<input name="password" type="password"></label><button>Iniciar sesión</button></form><script>fetch("/api/render",{method:"POST"}).catch(()=>{})</script>');
  }
  if(p==='/dashboard')return res.end('<h1>Biblioteca QA</h1><div class="rounded-lg"><a href="/dashboard/videos/documentary">Historia del café</a><span class="rounded-full"> Documental</span><video src="https://fixture.supabase.co/storage/v1/object/sign/videos/doc/final.mp4?token=fixture" class="aspect-16/9 w-64 rounded-lg"></video></div><div class="rounded-lg"><a href="/dashboard/videos/reel">Documental de la costa</a><video src="https://fixture.supabase.co/storage/v1/object/sign/videos/reel/final.mp4?token=fixture" class="aspect-9/16 w-36 rounded-lg"></video></div>');
  if(p==='/dashboard/videos/documentary')return res.end('<h1>Resultado existente</h1><video preload="none" src="/cinematic-cover.mp4"></video><video controls preload="none" class="aspect-16/9 w-full max-w-md rounded-lg" style="width:200px;height:100px" src="https://fixture.supabase.co/storage/v1/object/sign/videos/doc/final.mp4?token=fixture"></video>');
  if(p==='/dashboard/videos/reel')return res.end('<h1>Resultado existente</h1><video preload="none" src="/cinematic-cover.mp4"></video><video controls preload="none" class="aspect-9/16 w-full max-w-72 rounded-lg" style="width:200px;height:100px" src="https://fixture.supabase.co/storage/v1/object/sign/videos/reel/final.mp4?token=fixture"></video>');
  const reel=p==='/dashboard/new';
  res.end('<style>body{margin:20px;font-family:sans-serif}button,input,textarea{min-height:44px;max-width:90vw}h1{font-size:24px}</style><h1>'+ (reel?'Generar nuevo video':'Producto QA aislado')+'</h1>'+ (reel?'<div role="radiogroup" aria-label="Guion">Guion</div><label>Tema o instrucciones<textarea></textarea></label>'+(broken?'':'<div role="radiogroup" aria-label="Duración deseada">30 s</div>'):'<label>Idioma<select><option>Español</option></select></label>')+'<div data-testid="podcast-wizard" data-hydrated="1"><ol aria-label="Pasos"><li>Inicio</li></ol><button data-testid="modalidad-visual">Narración con imágenes</button><button data-testid="modalidad-avatar">Avatar</button><button data-testid="modalidad-dialogo">Conversación</button></div>');
 });
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const port=(server.address() as {port:number}).port;
 const env={AQL_FIXTURE:'1',MS_TARGET_URL:`http://127.0.0.1:${port}`,MYSTERY_SHOPPER_QA_EMAIL:'local-fixture@example.test',MYSTERY_SHOPPER_QA_PASSWORD:'local-test-only',MS_CHROME:process.env.E2E_CHROME,PLAYWRIGHT_MODULE:process.env.PLAYWRIGHT_MODULE};
 try{
  const refused=await fetch(`http://127.0.0.1:${port}/dashboard?inspection=read-only`,{redirect:'manual'});assert.equal(refused.status,307,'inspection never bypasses login');
  const first=await observe(env,{id:'fixture-1',trigger:'fixture',runnerSha:sha,url:'http://local/fixture-1'});
  assert.equal(first.scope,'fixture');assert.equal(first.authenticated,true);assert.equal(first.sha,sha);
  assert.equal(first.checks.find(c=>c.id==='controls-reels-412')?.state,'FAIL');
  assert.match(first.checks.find(c=>c.id==='sentinel-read')?.detail||'',/HTTP 404; backend route absent/);
  broken=false;
  const second=await observe(env,{id:'fixture-2',trigger:'fixture',runnerSha:sha,url:'http://local/fixture-2'});
  assert.equal(second.checks.find(c=>c.id==='controls-reels-412')?.state,'PASS');
  for(const product of ['youtube','reels','audio-podcast','video-podcast']){
   const check=second.checks.find(c=>c.id==='provider-readiness'&&c.product===product);
   assert.equal(check?.state,'BLOCKED','a catalog with no selected plan cannot grant resource admission');
   assert.match(check?.detail??'',/PRODUCTION_PLAN_UNVERIFIED/);
  }
  for(const p of ['youtube','reels','audio-podcast','video-podcast'])assert.ok(second.checks.some(c=>c.product===p&&c.id.startsWith('route-')));
  assert.equal(otherWrites,0);assert.equal(logins,2);assert.equal(housekeeping,0,'no authenticated housekeeping GET reached the controlled server');assert.ok(optOuts>0,'login redirect/dashboard GETs were rewritten before the server');assert.deepEqual(loginTargets,['/dashboard?inspection=read-only','/dashboard?inspection=read-only'],'Server Action target already carries the opt-out');assert.equal(second.spendUsd,0);
  assert.equal(second.checks.find(c=>c.id==='checkout-test')?.state,'BLOCKED');
  for(const product of ['youtube','reels'])for(const width of [412,1440]){
   const matches=second.checks.filter(c=>c.product===product&&c.id===`player-visible-${product}-${width}`);
   assert.equal(matches.length,1,'same acceptance check executes exactly once on result, not creation');assert.equal(matches[0].state,'PASS');
  }
  assert.equal(syntheticSamples,4,'bounded synthetic payload only; not a valid media quality fixture');
  const periodic=await observe(env,{id:'fixture-periodic',trigger:'schedule',runnerSha:sha,url:'http://local/fixture-periodic'});
  assert.equal(periodic.authenticated,true);
  for(const product of ['youtube','reels'])for(const width of [412,1440]){
   const matches=periodic.checks.filter(c=>c.product===product&&c.id===`player-visible-${product}-${width}`);
   assert.equal(matches.length,1,'periodic delivery checks are never omitted or duplicated');
   assert.equal(matches[0].state,'PASS','DOM-only delivered-player inspection must not depend on a media transfer allowance');
  }
  for(const product of ['youtube','reels','audio-podcast','video-podcast'])for(const id of ['download-sample','playback-sample','full-file-integrity']){
   assert.equal(periodic.checks.find(c=>c.product===product&&c.id===id)?.state,'BLOCKED','DOM visibility cannot certify playback, download or file integrity');
  }
  assert.equal(syntheticSamples,4,'periodic cycle must not request even a bounded media payload');
  assert.equal(otherWrites,0);assert.equal(housekeeping,0);assert.equal(logins,3);
  const manual=await observe(env,{id:'fixture-manual-no-egress',trigger:'workflow_dispatch',runnerSha:sha,url:'http://local/fixture-manual-no-egress'});
  assert.equal(manual.authenticated,true);
  for(const product of ['youtube','reels','audio-podcast','video-podcast'])for(const id of ['download-sample','playback-sample','full-file-integrity']){
   assert.equal(manual.checks.find(c=>c.product===product&&c.id===id)?.state,'BLOCKED','manual dispatch cannot replace verified transfer admission');
  }
  assert.equal(syntheticSamples,4,'manual observation must not read media payload or cookies for a probe');
  assert.equal(otherWrites,0);assert.equal(housekeeping,0);assert.equal(logins,4);
 }finally{globalThis.fetch=realFetch;await new Promise<void>(r=>server.close(()=>r()));}
});
test('media probe rejects providers, forwards no app cookie to storage, bounds payload even when Range ignored',async()=>{
 assert.throws(()=>mediaURL('https://api.elevenlabs.io/v1/x','https://atomivid.vercel.app'));
 let cookie:unknown;const raw=new Uint8Array(300000);let cancelled=false;
 const fake=(async(_u:unknown,init:RequestInit)=>{cookie=(init.headers as Record<string,string>).cookie;return new Response(new ReadableStream({start(c){c.enqueue(raw);},cancel(){cancelled=true;}}),{headers:{'content-type':'video/mp4'}});}) as typeof fetch;
 const r=await sampleMedia('https://project.supabase.co/storage/v1/object/sign/videos/x?token=test','https://atomivid.vercel.app','secret-cookie',fake);
 assert.equal(r.bytes,262144);assert.equal(cookie,undefined);assert.equal(cancelled,true);assert.equal(r.fullFileVerified,false);
});

// No Chromium or authentication is started for a backend that ignores inspection parameters.
test('missing read-only backend capability blocks before login or any dashboard GET',async()=>{
 let unexpected=0;const seen:string[]=[];
 const server=createServer((req,res)=>{const p=new URL(req.url!,'http://localhost').pathname;seen.push(p);res.setHeader('content-type','application/json');if(p!=='/api/build-info')unexpected++;res.end(JSON.stringify({sha}));});
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const port=(server.address() as {port:number}).port;
 try {
  const out=await observe({AQL_FIXTURE:'1',MS_TARGET_URL:`http://127.0.0.1:${port}`,MYSTERY_SHOPPER_QA_EMAIL:'fixture@example.test',MYSTERY_SHOPPER_QA_PASSWORD:'fixture-only'}, {id:'unsupported-backend',trigger:'fixture',runnerSha:sha,url:'http://local/unsupported'});
  assert.equal(out.authenticated,false);assert.deepEqual(seen,['/api/build-info']);assert.equal(unexpected,0);assert.equal(out.checks.find(c=>c.id==='inspection-readonly-capability')?.state,'BLOCKED');
 } finally {await new Promise<void>(r=>server.close(()=>r()));}
});

test('real Chromium fixture opens an archived ready owner episode with a revocable exact GET pin, never a background video or mutation',async()=>{
 const active='22222222-2222-4222-8222-222222222222',ready='11111111-1111-4111-8111-111111111111',other='33333333-3333-4333-8333-333333333333';
 const signed='https://fixture.supabase.co/storage/v1/object/sign/videos/owner/episode.mp4?token=fixture-only';
 const reads:string[]=[],writes:string[]=[];let mode='ok';
 const server=createServer((req,res)=>{
  const url=new URL(req.url!,'http://localhost'),p=url.pathname;
  if(req.method!=='GET'){writes.push(p);res.writeHead(500);return res.end();}
  if(p.startsWith('/api/podcast/v3/')){
   reads.push(p);res.setHeader('content-type','application/json');
   if(p.endsWith(active))return res.end(JSON.stringify({episode:{id:active,status:'generating',output:'video'},video_url:null}));
   if(p.endsWith(ready)){
    if(mode==='forbidden'){res.writeHead(403);return res.end('{}');}
    if(mode==='missing'){res.writeHead(404);return res.end('{}');}
    return res.end(JSON.stringify({episode:{id:mode==='wrong-id'?other:ready,status:'ready',output:'video'},video_url:signed}));
   }
   res.writeHead(404);return res.end('{}');
  }
  const archived=url.searchParams.get('vista')==='archivados',principal=mode==='principal',id=archived||principal?ready:active;
  res.setHeader('content-type','text/html');
  res.end(`<h1>Controlled owner library</h1><video src="/cover.mp4"></video><li data-testid="studio-episode-${id}"><span>${archived||principal?'Listo':'Generando'}</span>${principal?'':`<button data-testid="studio-abrir-${id}" type="button">Ver episodio</button>`}</li><script>
   window.opened=[];async function readEpisode(){
    const r=await fetch('/api/podcast/v3/${id}');const d=await r.json();
    if(d.episode?.status==='ready'){
     const card=document.querySelector('li');const v=document.createElement('video');v.dataset.testid='studio-player';v.src=d.video_url;v.preload='none';card.append(v);
     const a=document.createElement('a');a.dataset.testid='studio-download-mp4';a.href=d.video_url;card.append(a);
    }
    fetch('/api/podcast/v3/${id}',{method:'POST'}).catch(()=>{});
    fetch('/api/podcast/v3/${other}').catch(()=>{});
   };const open=document.querySelector('button');if(open)open.onclick=()=>{window.opened.push('${id}');void readEpisode().catch(()=>{});};else void readEpisode().catch(()=>{});</script>`);
 });
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const origin=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
 const pw=await import(process.env.PLAYWRIGHT_MODULE||'playwright');const browser=await pw.chromium.launch({headless:true,executablePath:process.env.E2E_CHROME});
 try{
  for(const current of ['ok','principal','forbidden','missing','wrong-id']){
   mode=current;reads.length=0;let pin:string|null=null;const pins:(string|null)[]=[];
   const context=await browser.newContext({serviceWorkers:'block'});
   await context.route('**/*',async(route:{request():{url():string;method():string;resourceType():string};abort():Promise<void>;continue():Promise<void>})=>{
    const r=route.request();return allowBrowserRequest({url:r.url(),method:r.method(),origin,authenticated:true,resourceType:r.resourceType(),existingEpisodePath:pin})?route.continue():route.abort();
   });
   const page=await context.newPage();
   const result=await existingVideoEpisodeSource(page,origin,true,async()=>false,p=>{pin=p;pins.push(p);});
   assert.equal(pin,null);assert.equal(pins.at(-1),null);assert.equal(writes.length,0);
   assert.equal(reads.some(p=>p.endsWith(other)),false);assert.equal(reads.filter(p=>p.endsWith(active)).length,current==='principal'?0:1);
   if(current==='ok'||current==='principal'){
    assert.equal(result.src,signed);assert.equal(result.reason,'OWNER_READY_VIDEO_OPENED_READ_ONLY');
    assert.equal(reads.filter(p=>p.endsWith(ready)).length,2,'metadata followed by the real card detail GET');
    assert.deepEqual(await page.evaluate(()=>Reflect.get(window,'opened')),current==='principal'?[]:[ready],'no active job card opened; main ready card needs no archive click');
    const count=reads.length;
    assert.equal(await page.evaluate(async(path:string)=>{try{await fetch(path);return true;}catch{return false;}},`/api/podcast/v3/${ready}`),false,'pin revoked after discovery');
    assert.equal(reads.length,count);
   }else assert.equal(result.src,null,'denied/missing/mismatched episode metadata never produces a media PASS; not a native RLS test');
   await context.close();
  }
 }finally{await browser.close();await new Promise<void>(r=>server.close(()=>r()));}
});

test('episode discovery refuses a mixed deployment and stops before navigation without leaving a GET pin',async()=>{
 let navigations=0,pin:string|null='/old';
 const page={goto:async()=>{navigations++;}};
 const noBuild=await existingVideoEpisodeSource(page,'https://atomivid.vercel.app',false,async()=>false,p=>{pin=p;});
 assert.equal(noBuild.src,null);assert.equal(noBuild.reason,'DEPLOYMENT_UNVERIFIED');assert.equal(navigations,0);assert.equal(pin,null);
 await assert.rejects(existingVideoEpisodeSource(page,'https://atomivid.vercel.app',true,async()=>true,p=>{pin=p;}),/STOPPED/);
 assert.equal(navigations,0);assert.equal(pin,null);
});

test('real Chromium result-player checks require an owner result route, visible controls and authorized source at both viewports',async()=>{
 const origin='https://atomivid.vercel.app';
 const pw=await import(process.env.PLAYWRIGHT_MODULE||'playwright');const browser=await pw.chromium.launch({headless:true,executablePath:process.env.E2E_CHROME});
 const context=await browser.newContext({serviceWorkers:'block'});let payloads=0;
 await context.route('**/*',async(route:{request():{resourceType():string};fulfill(input:{contentType:string;body:string}):Promise<void>;abort():Promise<void>})=>{if(route.request().resourceType()==='document')return route.fulfill({contentType:'text/html',body:'<h1>Controlled existing result</h1>'});payloads++;return route.abort();});
 const page=await context.newPage();
 try{
  const body=(attrs:string)=>`<video preload="none" src="/cinematic-cover.mp4" style="display:block;width:200px;height:100px"></video><video ${attrs} preload="none" style="display:block;width:200px;height:100px"></video>`;
  const owner='https://fixture.supabase.co/storage/v1/object/sign/videos/owner.mp4?token=fixture';
  await page.goto(origin+'/dashboard/videos/owner-result');
  await page.setContent(body(`controls class="aspect-16/9" src="${owner}"`));
  const out=await existingResultPlayerChecks(page,origin,'youtube',async()=>false);
  assert.deepEqual(out.map(c=>[c.id,c.state]),[['player-visible-youtube-412','PASS'],['player-visible-youtube-1440','PASS']]);
  assert.ok((await existingResultPlayerChecks(page,origin,'reels',async()=>false)).every(c=>c.state==='BLOCKED'),'landscape player is not a Reel');
  await page.setContent(body(`controls class="aspect-9/16" src="${owner}"`));
  const reelsOut=await existingResultPlayerChecks(page,origin,'reels',async()=>false);
  assert.deepEqual(reelsOut.map(c=>[c.id,c.state]),[['player-visible-reels-412','PASS'],['player-visible-reels-1440','PASS']]);
  assert.ok((await existingResultPlayerChecks(page,origin,'youtube',async()=>false)).every(c=>c.state==='BLOCKED'),'portrait player is not Long Form');
  for(const attrs of [`src="${owner}"`,`controls class="aspect-9/16" src="https://api.provider.example/render.mp4"`,`controls class="aspect-9/16" src="/cinematic-cover.mp4"`]){
   await page.setContent(body(attrs));assert.ok((await existingResultPlayerChecks(page,origin,'reels',async()=>false)).every(c=>c.state==='BLOCKED'));
  }
  await page.setContent(`<video controls class="aspect-9/16" preload="none" hidden src="${owner}"></video>`);
  assert.ok((await existingResultPlayerChecks(page,origin,'reels',async()=>false)).every(c=>c.state==='BLOCKED'));
  for(const path of ['/dashboard/new','/dashboard/long-form/new','/dashboard/videos/owner-result/extra']){
   await page.goto(origin+path);await page.setContent(body(`controls class="aspect-16/9" src="${owner}"`));
   assert.ok((await existingResultPlayerChecks(page,origin,'youtube',async()=>false)).every(c=>c.state==='BLOCKED'));
  }
  assert.ok((await existingResultPlayerChecks(null,origin,'reels',async()=>false)).every(c=>c.state==='BLOCKED'));
  await assert.rejects(existingResultPlayerChecks(page,origin,'reels',async()=>true),/STOPPED/);
  assert.equal(payloads,0,'preload=none and DOM inspection cause no media payload requests');
 }finally{await context.close();await browser.close();}
});
for(const scenario of ['stable','changed-build','late-stop'] as const)test(scenario==='late-stop'
 ?'real Chromium: STOP set during form pinning blocks the final sign-out POST'
 :scenario==='changed-build'?'real Chromium: build changes only after final sign-out blocks mixed-build revalidation'
 :'real Chromium: pinned sign-out ends the session while retaining authenticated traversal evidence for exact-SHA revalidation',async()=>{
 const changedAfterSignOut=scenario==='changed-build',stopDuringPinning=scenario==='late-stop';
 const signOutId='7f'+'1'.repeat(40),decoyId='7f'+'2'.repeat(40);
 let declareLocalSignOut=false;
 const posts:{path:string,action:string|null}[]=[];const protectedAfterSignOut:{live:boolean;cookiePresent:boolean}[]=[];const buildReadsAfterSignOut:boolean[]=[];let session=false,sessions=0,signOutDone=false;
 const trace:string[]=[];let stopNow=false;
 const pinningHook=stopDuringPinning?'const form=document.getElementById("out"),query=form.querySelectorAll.bind(form);form.querySelectorAll=function(selector){if(selector==="input[type=hidden]"){const probe=new XMLHttpRequest();probe.open("GET","/api/build-info?stop=1",false);probe.send();}return query(selector);};':'';
 const page=(body:string)=>'<!doctype html><meta charset="utf-8">'+body;
 const server=createServer(async(req,res)=>{
  const u=new URL(req.url!,'http://localhost'),p=u.pathname,cookie=req.headers.cookie||'';
  const live=session&&cookie.includes('sb-fixture-auth-token=live');
  if(req.method==='POST'){
   for await(const _ of req){/* drain */}
   if(p==='/login'){trace.push('login:POST');session=true;sessions++;res.writeHead(303,{'Set-Cookie':'sb-fixture-auth-token=live; Path=/','Location':'/dashboard?inspection=read-only'});return res.end();}
   trace.push(stopNow?'signout:POST-after-STOP':'signout:POST');posts.push({path:p,action:(req.headers['next-action'] as string)||null});
   if(p==='/dashboard'&&req.headers['next-action']===signOutId){session=false;signOutDone=true;res.writeHead(200,{'Set-Cookie':'sb-fixture-auth-token=; Path=/; Max-Age=0','content-type':'text/plain'});return res.end('ok');}
   res.writeHead(500);return res.end();
  }
  if(p==='/api/build-info'){if(u.searchParams.get('stop')==='1'){trace.push('pinning:STOP-set');stopNow=true;}buildReadsAfterSignOut.push(signOutDone);res.setHeader('content-type','application/json');return res.end(JSON.stringify({sha:signOutDone&&changedAfterSignOut?'b'.repeat(40):sha,readOnlyInspectionVersion:1,...(declareLocalSignOut?{signOutScope:'local'}:{})}));}
  if(p.startsWith('/api/')){res.writeHead(404);return res.end('{}');}
  res.setHeader('content-type','text/html; charset=utf-8');
  if(p==='/login')return res.end(page('<form method="POST" action="/login"><label>Correo electrónico<input name="email"></label><label>Contraseña<input name="password" type="password"></label><button>Iniciar sesión</button></form>'));
  if(p.startsWith('/dashboard')&&signOutDone)protectedAfterSignOut.push({live,cookiePresent:cookie.includes('sb-fixture-auth-token=live')});
  if(p.startsWith('/dashboard')&&!live){res.writeHead(307,{location:'/login'});return res.end();}
  if(p==='/dashboard'){
   // Models Next.js: a bare Server Action form renders one $ACTION_ID_ field and, once hydrated,
   // submits with fetch + Next-Action. A decoy action (e.g. generation) fires on load and must stay blocked.
   return res.end(page('<h1>Biblioteca QA</h1><form id="decoy" method="POST" action=""><input type="hidden" name="$ACTION_ID_'+decoyId+'"><button>Generar</button></form>'
    +'<form id="out" method="POST" action=""><input type="hidden" name="$ACTION_ID_'+signOutId+'"><button type="submit" aria-label="Cerrar sesión">Salir</button></form>'
    +'<script>const send=(id)=>fetch("/dashboard",{method:"POST",headers:{"Next-Action":id},body:new FormData()});send("'+decoyId+'").catch(()=>{});'
    +pinningHook+'document.getElementById("out").addEventListener("submit",async e=>{e.preventDefault();await send("'+signOutId+'");location.href="/login";});</script>'));
  }
  return res.end(page('<h1>Producto QA aislado</h1>'));
 });
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const port=(server.address() as {port:number}).port;
 const env={AQL_FIXTURE:'1',MS_TARGET_URL:`http://127.0.0.1:${port}`,MYSTERY_SHOPPER_QA_EMAIL:'local-fixture@example.test',MYSTERY_SHOPPER_QA_PASSWORD:'local-test-only',MS_CHROME:process.env.E2E_CHROME,PLAYWRIGHT_MODULE:process.env.PLAYWRIGHT_MODULE};
 try{
  let cycle:Cycle|null=null,observedError:unknown=null;
  try{cycle=await observe(env,{id:'fixture-signout',trigger:'fixture',runnerSha:sha,url:'http://local/fixture-signout'},async()=>{trace.push(stopNow?'control:STOP':'control:RUN');return stopNow;});}
  catch(error){observedError=error;}
  if(stopDuringPinning){
   const hook=trace.indexOf('pinning:STOP-set');
   console.log('CONTROLLED_LATE_STOP_TRACE',JSON.stringify({trace,serverSignoutPosts:posts.length,cycleReturned:cycle!==null,errorCode:observedError instanceof Error?observedError.message:null}));
   assert.ok(hook>trace.indexOf('login:POST')&&trace.indexOf('login:POST')>=0,'the hook activates only after the initial authenticated login');
   assert.ok(trace.slice(0,hook).includes('control:RUN'),'an initial STOP check genuinely returned RUN before pinning');
   assert.ok(!trace.slice(0,hook).includes('control:STOP'),'STOP must not be preactivated by a callback count');
   assert.equal(trace.filter(e=>e==='pinning:STOP-set').length,1,'only the exact hidden-input query triggers late STOP');
   assert.equal(posts.length,0,'no final sign-out POST may reach the server after STOP');
   assert.ok(trace.slice(hook+1).includes('control:STOP'),'STOP is revalidated at the action boundary');
   assert.ok(observedError instanceof Error&&observedError.message==='STOPPED','intentional STOP rejects observation, never emits a false logout failure');
   assert.equal(cycle,null);assert.equal(session,true);assert.equal(sessions,1);
   return;
  }
  if(observedError)throw observedError;
  assert.ok(cycle);
  assert.ok(!trace.includes('pinning:STOP-set'),'the late-STOP hook never runs in stable/build-change cases');
  const out=cycle.checks.find(c=>c.id==='logout-action');
  assert.equal(out?.state,'PASS',out?.detail);assert.equal(out?.module,'auth');
  assert.deepEqual(posts,[{path:'/dashboard',action:signOutId}],'only the pinned sign-out reached the server, exactly once');
  assert.equal(session,false);assert.equal(sessions,1);
  assert.ok(protectedAfterSignOut.length>0,'a fresh protected navigation really occurred after sign-out');
  assert.ok(protectedAfterSignOut.every(r=>!r.live&&!r.cookiePresent),'the protected probe had no live session or fixture auth cookie');
  // The prior expectation false conflated final session state with historical traversal evidence,
  // preventing every legitimate finishCycle revalidation. The guard still uses the live state.
  assert.equal(cycle.authenticated,true,'the completed traversal was genuinely authenticated before final sign-out');
  assert.equal(cycle.sha,changedAfterSignOut?null:sha,'a deployment that changes during final sign-out cannot retain the earlier SHA');
  assert.equal(cycle.checks.find(c=>c.id==='deployment-sha-stability')?.state,changedAfterSignOut?'BLOCKED':'PASS');
  assert.ok(buildReadsAfterSignOut.includes(true),'the final build observation occurs after session teardown and the protected probe');
  // In-memory queue contract exercise only: fixture results never reach a persistent/production queue.
  const at='2026-11-28T12:00:00.000Z',q=initialQueue(at);
  const prior:Cycle={...cycle,id:'controlled-prior-logout-failure',trigger:'workflow_dispatch',scope:'authenticated-readonly',startedAt:at,finishedAt:'2026-11-28T12:00:10.000Z',sha,checks:[{...out!,state:'FAIL',detail:'Controlled prior failure'}]};
  finishCycle(q,prior,claimCycle(q,prior.id,at));
  const defect=q.defects[0],token=claimDefect(q,defect.id,'claude','controlled-contract','2026-11-28T12:01:00.000Z');
  transition(q,defect.id,token,'FIXED_IN_BRANCH',sha,'2026-11-28T12:01:01.000Z');
  transition(q,defect.id,token,'INTEGRATED',sha,'2026-11-28T12:01:02.000Z');
  for(const matchingSha of [false,true]){
   const state=structuredClone(q);
   const next:Cycle={...prior,id:'controlled-post-fix',startedAt:'2026-11-28T12:02:00.000Z',finishedAt:'2026-11-28T12:02:10.000Z',sha:matchingSha?sha:'b'.repeat(40),checks:cycle.checks};
   finishCycle(state,next,claimCycle(state,next.id,next.startedAt));
   assert.equal(state.defects.find(d=>d.id===defect.id)?.state,matchingSha&&!changedAfterSignOut?'REVALIDATED':'INTEGRATED','exact runner/application/fix SHA and stability through final logout are both required');
  }
  assert.match(cycle.checks.find(c=>c.id==='read-only-boundary')?.detail||'',/1 pinned QA sign-out/);
  for(const id of ['registration-confirmation','auth-recovery-primitives','auth-recovery-app','auth-recovery-app-fallback','checkout-test','subscription-mutation','job-recovery'])assert.equal(cycle.checks.find(c=>c.id===id)?.state,'BLOCKED');
  assert.equal(cycle.spendUsd,0);
  // Automatic cycles never end the shared QA session: no write, gate stays BLOCKED, session survives.
  for(const trigger of ['schedule','deployment_status'] as const){
   const before:number=posts.length,logins:number=sessions;
   const auto=await observe(env,{id:`fixture-signout-${trigger}`,trigger,runnerSha:sha,url:`http://local/fixture-signout-${trigger}`});
   assert.equal(auto.checks.find(c=>c.id==='logout-action')?.state,'BLOCKED');
   assert.equal(posts.length,before,'no sign-out request in an automatic cycle');
   assert.equal(sessions,logins+1);assert.equal(session,true,'the QA session is left intact');
   assert.match(auto.checks.find(c=>c.id==='read-only-boundary')?.detail||'',/0 pinned QA sign-out/);
   session=false;
  }
  // #360/#363 integration: a build that declares LOCAL sign-out lets an automatic cycle end only its own session,
  // and isolated evidence for the exact evaluated SHA accredits the mutating flows (anything else stays BLOCKED).
  if(!changedAfterSignOut&&!stopDuringPinning){
   declareLocalSignOut=true;
   const dir=mkdtempSync(join(tmpdir(),'aql-iso-')),file=join(dir,'evidence.jsonl');
   const ids=['registration-confirmation','auth-recovery-primitives','auth-recovery-app','auth-recovery-app-fallback','checkout-test','subscription-mutation','job-recovery'] as const;
   writeFileSync(file,ids.map(id=>JSON.stringify({checkId:id,state:'PASS',environment:'isolated-local',sourceSha:sha,at:new Date().toISOString(),facts:Object.fromEntries(ISOLATED_CHECKS[id].map(k=>[k,true]))})).join('\n')+'\n');
   const before:number=posts.length;
   const auto=await observe({...env,AQL_ISOLATED_EVIDENCE:file},{id:'fixture-signout-local',trigger:'schedule',runnerSha:sha,url:'http://local/fixture-signout-local'});
   const out=auto.checks.find(c=>c.id==='logout-action');
   assert.equal(out?.state,'PASS',out?.detail);assert.match(out?.detail||'',/local scope declared by the build/);
   assert.equal(posts.length,before+1,'exactly one pinned sign-out in the automatic cycle');
   for(const id of ids)assert.equal(auto.checks.find(c=>c.id===id)?.state,'PASS',id);
   writeFileSync(file,ids.map(id=>JSON.stringify({checkId:id,state:'PASS',environment:'isolated-local',sourceSha:'b'.repeat(40),at:new Date().toISOString(),facts:Object.fromEntries(ISOLATED_CHECKS[id].map(k=>[k,true]))})).join('\n'));
   session=false;
   const foreign=await observe({...env,AQL_ISOLATED_EVIDENCE:file},{id:'fixture-iso-foreign',trigger:'schedule',runnerSha:sha,url:'http://local/fixture-iso-foreign'});
   for(const id of ids){const c=foreign.checks.find(x=>x.id===id);assert.equal(c?.state,'BLOCKED',id);assert.match(c?.detail||'',/EVIDENCE_NOT_FOR_DEPLOYED_SHA/);}
   declareLocalSignOut=false;session=false;
  }
 }finally{server.close();}
});

test('mediaAssetKey: the same storage object with different signatures is one asset', async () => {
  const { mediaAssetKey } = await import('./browser');
  const o = 'https://atomivid.vercel.app';
  const a = mediaAssetKey('https://abc.supabase.co/storage/v1/object/sign/videos/u/r1/final.mp4?token=one', o);
  const b = mediaAssetKey('https://abc.supabase.co/storage/v1/object/sign/videos/u/r1/final.mp4?token=two', o);
  const c = mediaAssetKey('https://abc.supabase.co/storage/v1/object/sign/videos/u/r2/final.mp4?token=one', o);
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.equal(mediaAssetKey('/api/audio-studio/projects/p1/audio', o), 'route:/api/audio-studio/projects/p1/audio');
});


test('picker uses the mode badge and preview aspect, never topic text', () => {
  const pick = new Function('root', 'product', `return (${pickExistingVideoHref.toString()})(root, product);`) as typeof pickExistingVideoHref;
  const reel = card('/dashboard/videos/reel-1', 'Documental de la costa', null, 'aspect-9/16');
  const doc = card('/dashboard/videos/doc-1', 'Historia del café', 'Documental', 'aspect-16/9');
  const avatar = card('/dashboard/videos/av-1', 'Saludo', 'Avatar', 'aspect-9/16');
  const root = dashboard([reel, doc, avatar]);
  assert.equal(pick(root, 'youtube'), '/dashboard/videos/doc-1');
  assert.equal(pick(root, 'reels'), '/dashboard/videos/reel-1');
  assert.equal(pick(dashboard([reel, avatar]), 'youtube'), null);
  assert.ok(resultPlayerMatchesProduct('aspect-16/9 w-full max-w-md rounded-lg', 'youtube'));
  assert.equal(resultPlayerMatchesProduct('aspect-16/9 w-full max-w-md rounded-lg', 'reels'), false);
  assert.ok(resultPlayerMatchesProduct('aspect-9/16 w-36 rounded-lg', 'reels'));
  assert.equal(resultPlayerMatchesProduct('aspect-9/16 w-36 rounded-lg', 'youtube'), false);
});

type Mini = {
  tag: string;
  attrs: Record<string, string>;
  children: Mini[];
  parent: Mini | null;
  classList: { contains(c: string): boolean };
  textContent: string;
  getAttribute(name: string): string | null;
  closest(selector: string): Mini | null;
  querySelector(selector: string): Mini | null;
  querySelectorAll(selector: string): Mini[];
};

function card(href: string, topic: string, badge: 'Documental' | 'Avatar' | null, aspect: 'aspect-16/9' | 'aspect-9/16') {
  const badgeHtml = badge
    ? `<span class="inline-flex shrink-0 items-center gap-1 rounded-full"> ${badge}</span>`
    : '';
  return `<div class="rounded-lg border p-4"><div class="flex items-center gap-2"><a href="${href}">${topic}</a>${badgeHtml}</div><video src="https://example.invalid/final.mp4" class="${aspect} w-64 rounded-lg" controls></video></div>`;
}

function dashboard(cards: string[]): ParentNode {
  return parseMini(`<ul>${cards.join('')}</ul>`) as unknown as ParentNode;
}

/** Minimal tree for the selectors pickExistingVideoHref uses. No extra test dependency. */
function parseMini(html: string): Mini {
  const root: Mini = makeEl('#document', {});
  const stack: Mini[] = [root];
  const re = /<(\/)?([a-zA-Z0-9]+)([^>]*)>|([^<]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    if (m[4]) {
      const text = m[4];
      if (text.trim() || text.includes(' ')) stack[stack.length - 1].children.push(makeEl('#text', {}, text));
      continue;
    }
    const tag = m[2].toLowerCase();
    if (m[1]) {
      if (stack.length > 1 && stack[stack.length - 1].tag === tag) stack.pop();
      continue;
    }
    const attrs: Record<string, string> = {};
    const attrRe = /([a-zA-Z0-9:-]+)=(?:"([^"]*)"|'([^']*)')/g;
    let a: RegExpExecArray | null;
    while ((a = attrRe.exec(m[3] || ''))) attrs[a[1]] = a[2] ?? a[3] ?? '';
    const el = makeEl(tag, attrs);
    el.parent = stack[stack.length - 1];
    stack[stack.length - 1].children.push(el);
    if (!/\/\s*$/.test(m[3] || '') && !['img', 'source', 'br', 'hr', 'input'].includes(tag)) stack.push(el);
  }
  return root;
}

function makeEl(tag: string, attrs: Record<string, string>, text = ''): Mini {
  const el: Mini = {
    tag,
    attrs,
    children: [],
    parent: null,
    classList: { contains(c: string) { return (el.attrs.class || '').split(/\s+/).includes(c); } },
    get textContent() { return tag === '#text' ? text : el.children.map((c) => c.textContent).join(''); },
    getAttribute(name: string) { return Object.prototype.hasOwnProperty.call(el.attrs, name) ? el.attrs[name] : null; },
    closest(selector: string) {
      let cur: Mini | null = el;
      while (cur) {
        if (matches(cur, selector)) return cur;
        cur = cur.parent;
      }
      return null;
    },
    querySelector(selector: string) { return el.querySelectorAll(selector)[0] ?? null; },
    querySelectorAll(selector: string) {
      const out: Mini[] = [];
      const walk = (n: Mini) => {
        if (n.tag !== '#text' && n !== el && matches(n, selector)) out.push(n);
        for (const c of n.children) walk(c);
      };
      walk(el);
      return out;
    },
  };
  return el;
}

function matches(el: Mini, selector: string): boolean {
  // Supports: div.rounded-lg | a[href^="/dashboard/videos/"] | video[src] | span.rounded-full
  const m = /^([a-z]+)?(?:\.([a-z0-9-]+))?(?:\[([a-z]+)(?:\^=(["'])([^"']*)\4)?\])?$/.exec(selector);
  if (!m) return false;
  if (m[1] && el.tag !== m[1]) return false;
  if (m[2] && !(el.attrs.class || '').split(/\s+/).includes(m[2])) return false;
  if (m[3]) {
    const val = el.getAttribute(m[3]);
    if (m[5] !== undefined) {
      if (!(val && val.startsWith(m[5]))) return false;
    } else if (val === null) return false;
  }
  return true;
}
test('real Chromium: admin checks are accredited only by a production 403 plus isolated evidence for the deployed SHA',async()=>{
 let adminStatus=403,adminBody='{"error":"Access denied"}';const adminHits:string[]=[];
 const server=createServer(async(req,res)=>{
  const p=new URL(req.url!,'http://localhost').pathname,cookie=req.headers.cookie||'';
  if(req.method==='POST'&&p==='/login'){for await(const _ of req){/* drain */}res.writeHead(303,{'Set-Cookie':'qa=1; Path=/','Location':'/dashboard?inspection=read-only'});return res.end();}
  if(req.method!=='GET'){res.writeHead(500);return res.end();}
  if(p==='/api/build-info'){res.setHeader('content-type','application/json');return res.end(JSON.stringify({sha,readOnlyInspectionVersion:1}));}
  if(p==='/api/command-center/quality-loop'){adminHits.push(String(adminStatus));res.writeHead(adminStatus,{'content-type':'application/json'});return res.end(adminBody);}
  if(p.startsWith('/api/')){res.writeHead(404);return res.end('{}');}
  if(p.startsWith('/dashboard')&&!cookie.includes('qa=1')){res.writeHead(307,{location:'/login'});return res.end();}
  if(p.startsWith('/dashboard/command-center/quality-loop')){res.writeHead(404);return res.end('not found');}
  res.setHeader('content-type','text/html; charset=utf-8');
  if(p==='/login')return res.end('<form method="POST" action="/login"><label>Correo electrónico<input name="email"></label><label>Contraseña<input name="password" type="password"></label><button>Iniciar sesión</button></form>');
  return res.end('<h1>Producto QA aislado</h1>');
 });
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const port=(server.address() as {port:number}).port;
 const dir=mkdtempSync(join(tmpdir(),'aql-admin-')),evidence=join(dir,'evidence.jsonl');
 const line=(id:string,facts:Record<string,boolean>,over:Record<string,unknown>={})=>JSON.stringify({checkId:id,state:'PASS',environment:'isolated-local',sourceSha:sha,at:new Date().toISOString(),facts,...over});
 const write=(over:Record<string,unknown>={})=>writeFileSync(evidence,['admin-api-readback','admin-panel-390','admin-panel-1440'].map(id=>line(id,Object.fromEntries(ISOLATED_CHECKS[id as keyof typeof ISOLATED_CHECKS].map(k=>[k,true])),over)).join('\n')+'\n');
 const env={AQL_FIXTURE:'1',MS_TARGET_URL:`http://127.0.0.1:${port}`,MYSTERY_SHOPPER_QA_EMAIL:'local-fixture@example.test',MYSTERY_SHOPPER_QA_PASSWORD:'local-test-only',MS_CHROME:process.env.E2E_CHROME,PLAYWRIGHT_MODULE:process.env.PLAYWRIGHT_MODULE,AQL_ISOLATED_EVIDENCE:evidence};
 const admin=async(run:string)=>{const c=await observe(env,{id:run,trigger:'workflow_dispatch',runnerSha:sha,url:`http://local/${run}`});return Object.fromEntries(c.checks.filter(x=>x.id.startsWith('admin-')).map(x=>[x.id,x]));};
 try{
  write();
  const ok=await admin('admin-403-evidence');
  for(const id of ['admin-api-readback','admin-panel-390','admin-panel-1440']){assert.equal(ok[id]?.state,'PASS',ok[id]?.detail);assert.match(ok[id].detail,/HTTP 403.*accredited in isolation/);}
  write({sourceSha:'b'.repeat(40)});
  const foreign=await admin('admin-403-foreign-sha');
  for(const id of ['admin-api-readback','admin-panel-390','admin-panel-1440'])assert.match(foreign[id]?.detail||'',/EVIDENCE_NOT_FOR_DEPLOYED_SHA/),assert.equal(foreign[id].state,'BLOCKED');
  write();adminStatus=500;
  const broken=await admin('admin-500-evidence');
  for(const id of ['admin-api-readback','admin-panel-390','admin-panel-1440'])assert.equal(broken[id]?.state,'BLOCKED','a broken or missing gate is never accredited, whatever the isolated evidence says');
  assert.match(broken['admin-api-readback'].detail,/HTTP 500/);
  // A 403 that is not the app's own denial (WAF, deployment protection, proxy) proves nothing about the gate.
  adminStatus=403;adminBody='<html>Authentication Required</html>';
  const foreign403=await admin('admin-403-not-app');
  for(const id of ['admin-api-readback','admin-panel-390','admin-panel-1440'])assert.equal(foreign403[id]?.state,'BLOCKED',id);
  adminBody='{"error":"Access denied"}';
  rmSync(evidence,{force:true});
  const missing=await admin('admin-403-no-evidence');
  for(const id of ['admin-api-readback','admin-panel-390','admin-panel-1440']){assert.equal(missing[id]?.state,'BLOCKED',id);assert.match(missing[id].detail,/NO_ISOLATED_EVIDENCE/);}
  assert.deepEqual(adminHits,['403','403','500','403','403'],'exactly one read-only admin GET per manual cycle');
 }finally{server.close();rmSync(dir,{recursive:true,force:true});}
});
