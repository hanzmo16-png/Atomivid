import assert from 'node:assert/strict';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
if(process.env.CONTEXT_E2E_ACK!=='SYNTHETIC_LOCAL_ONLY')throw Error('LOCAL_FIXTURE_ACK_REQUIRED');
const base='http://127.0.0.1:3300';
const browser=await chromium.launch({headless:true,executablePath:process.env.E2E_CHROME || '/usr/bin/chromium'});
let passed=0;const check=(condition,name)=>{assert.ok(condition,name);passed++;console.log('PASS '+name);};
try{
 const anon=await fetch(base+'/api/mystery-shopper/production-context');check(anon.status===401,'anonymous denied before context read');
 for(const [email,password,expected] of [['pilot-owner@local.test','local-pass-owner-1',200],['intruso@local.test','local-pass-other-2',403]]){
  const c=await browser.newContext({baseURL:base,viewport:{width:412,height:915}});const p=await c.newPage();
  await p.goto('/login?redirectedFrom='+encodeURIComponent('/dashboard?inspection=read-only'));
  await p.locator('input[name=email]').fill(email);await p.locator('input[name=password]').fill(password);
  await p.locator('form button[type=submit]').last().click();await p.waitForURL(/\/dashboard/,{timeout:60000});
  const r=await p.evaluate(async()=>{const r=await fetch('/api/mystery-shopper/production-context',{cache:'no-store'});return {status:r.status,cache:r.headers.get('cache-control'),data:await r.json()};});
  check(r.status===expected,expected===200?'authorized QA session accepts read-only context':'other account denied');
  check(r.cache==='private, no-store, max-age=0','context is private and noncacheable');
  if(expected===200){
   check(r.data.products.youtube.state==='KNOWN','real SELECT + RLS resolves confirmed synthetic plan: '+r.data.products.youtube.reason);
   check(/^[a-f0-9]{64}$/.test(r.data.products.youtube.fingerprint),'attempt fingerprint available');
   check(r.data.products.youtube.executionReadiness==='UNKNOWN','paid observation never claims whole execution readiness');
   check(['reels','audio-podcast','video-podcast'].every(x=>r.data.products[x].state==='UNKNOWN'),'unpersisted/missing contexts stay UNKNOWN');
   check(!/script_json|00000000|11111111|user_id|reserved_usd|spentUsd|available|signedUrl/.test(JSON.stringify(r.data)),'no private rows, amounts or credentials in projection');
   const post=await p.evaluate(async()=>{const r=await fetch('/api/mystery-shopper/production-context',{method:'POST'});return r.status;});
   check(post===405,'mutating HTTP method unsupported');
  }
  await c.close();
 }
 console.log(JSON.stringify({scope:'LOCAL_NEXT_POSTGRES_POSTGREST_SYNTHETIC_AUTH_FIXTURE',PASS:passed,FAIL:0,paidCalls:0}));
}finally{await browser.close();}
