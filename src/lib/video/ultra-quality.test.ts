import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { ProductionProfileSchema, resolveProductionProfile, productionProfileInstructions, productionProfileIssues, type ProductionProfile } from "./brand";
import { originalLogoDataUrl, loadOriginalBrandLogo, assertOriginalLogoDecodes, MAX_BRAND_LOGO_BYTES } from "./brand-asset";
import { canAccessOwnerPodcast, isOwnerPodcastPath, canAccessLongFormBeta } from "./long-form/private-access";
import { podcastWorkerOwnerAllowed } from "../podcast/v3/owner-check";
import { buildScriptRequest, buildOwnScriptRequest } from "../ai/script";
import { scriptGenerationCeilingUsd } from "../supply/production-check";
const owner = "11111111-1111-4111-8111-111111111111", other = "22222222-2222-4222-8222-222222222222";
const confirmed = { id: owner, email_confirmed_at: "2026-12-16T00:00:00Z" };
const env = { INTERNAL_PRODUCTION_OWNER_USER_ID: owner, BETA_QA_USER_IDS: other };
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAABAAAAAICAYAAADwdn+XAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAF0lEQVQokWN4dn7+f0oww6gB/4dBGAAAOpipkD5b32AAAAAASUVORK5CYII=", "base64");
const ad: ProductionProfile = {category:"advertising",brand:{name:"Marca",description:"Servicio aportado por el cliente",facts:[{claim:"Garantía de 2 años",evidence:"Ficha aportada por el cliente"}],callToAction:"Consulta condiciones",logo:{path:owner+"/brand/original.png",mime:"image/png",sha256:createHash("sha256").update(png).digest("hex")}}};
test("owner gate ignores beta, email likeness and client roles, and needs confirmed identity",()=>{
 assert.equal(canAccessOwnerPodcast(confirmed,env),true);
 for(const user of [null,{id:other,email_confirmed_at:confirmed.email_confirmed_at},{id:owner},{id:other,email:"hans@example.com",email_confirmed_at:confirmed.email_confirmed_at}]) assert.equal(canAccessOwnerPodcast(user,env),false);
 assert.equal(canAccessOwnerPodcast(confirmed,{}),false);
 assert.equal(canAccessLongFormBeta({id:other,email_confirmed_at:confirmed.email_confirmed_at},env),true);
});
test("all podcast page/API descendants protected without swallowing similarly named products",()=>{
 for(const p of ["/api/podcast","/api/podcast/v3/id","/api/podcast-editor/episode/v1/verify","/api/audio-studio/project/download","/dashboard/podcast/editor/id/1","/dashboard/audio-studio"]) assert.equal(isOwnerPodcastPath(p),true,p);
 for(const p of ["/api/podcast-other","/api/internal/studio-owner","/dashboard/new"]) assert.equal(isOwnerPodcastPath(p),false,p);
});
test("worker refuses global enable and QA pilot, before any remote request when owner configured",async()=>{
 let calls=0; const fetcher=(async()=>{calls++;throw Error("must not call");}) as typeof fetch;
 assert.equal(await podcastWorkerOwnerAllowed(other,{...env,PODCAST_V3_ENABLED:"1",PODCAST_V3_QA_PILOT:"1"},fetcher),false);
 assert.equal(await podcastWorkerOwnerAllowed(owner,env,fetcher),true); assert.equal(calls,0);
 assert.equal(await podcastWorkerOwnerAllowed("not-a-uuid",{},fetcher),false);
 assert.equal(await podcastWorkerOwnerAllowed(other,{PODCAST_V3_OWNER_USER_ID:other},fetcher),false,"el piloto legado no acredita al propietario canónico");
});
test("signed owner probe fails closed and QA response cannot grant ownership",async()=>{
 const config={SUPABASE_SERVICE_ROLE_KEY:"x".repeat(40),PODCAST_V3_APP_URL:"https://isolated.invalid"};
 for(const body of [{owner:true,qaPilot:true},{internalOwner:false},{internalOwner:"true"}]) {
  assert.equal(await podcastWorkerOwnerAllowed(owner,config,(async()=>Response.json(body)) as typeof fetch),false);
 }
 assert.equal(await podcastWorkerOwnerAllowed(owner,config,(async()=>{throw Error("offline");}) as typeof fetch),false);
 assert.equal(await podcastWorkerOwnerAllowed(owner,config,(async()=>Response.json({internalOwner:true})) as typeof fetch),true);
});
test("four categories reuse precisely the existing two engine contracts",()=>{
 for(const category of ["youtube","shorts","documentary_education","advertising"] as const){
  const p=category==="advertising"?ad:{category};
  assert.equal(resolveProductionProfile(p,category==="youtube"?"long_form":"short",owner)?.category,category);
 }
 assert.throws(()=>resolveProductionProfile({category:"shorts"},"long_form",owner));
 assert.throws(()=>resolveProductionProfile({category:"youtube"},"short",owner));
 assert.throws(()=>ProductionProfileSchema.parse({category:"advertising"}));
 assert.throws(()=>ProductionProfileSchema.parse({category:"shorts",focus:"education"}));
});
test("logo ownership cannot be passed with traversal, URL, encoding or another account",()=>{
 for(const path of [other+"/brand/a.png",owner+"/brand/../a.png",owner+"/brand/%2e/a.png","https://evil.test/a.png",owner+"/brand/a.png?x"]){
  assert.throws(()=>resolveProductionProfile({...ad,brand:{...ad.brand!,logo:{...ad.brand!.logo!,path}}},"short",owner));
 }
});
test("original logo remains byte-identical and requires digest, size and raster signature",()=>{
 const logo=ad.brand!.logo!;
 assert.equal(originalLogoDataUrl(png,logo),"data:image/png;base64,"+png.toString("base64"));
 assert.throws(()=>originalLogoDataUrl(png,{...logo,sha256:"0".repeat(64)}));
 assert.throws(()=>originalLogoDataUrl(Buffer.from("<svg/>"),logo));
 assert.throws(()=>originalLogoDataUrl(Buffer.alloc(MAX_BRAND_LOGO_BYTES+1),logo));
 const bomb=Buffer.from(png);bomb.writeUInt32BE(100000,16);assert.throws(()=>originalLogoDataUrl(bomb,{...logo,sha256:createHash("sha256").update(bomb).digest("hex")}));
});
test("logo metadata failure prevents download; verified logo has one bounded storage read",async()=>{
 let reads=0;
 const storage={list:async()=>({data:[{name:"original.png",metadata:{size:png.length}}],error:null}),download:async()=>{reads++;return {data:new Blob([new Uint8Array(png)]),error:null};}};
 assert.equal(await loadOriginalBrandLogo(ad,"short",owner,storage),"data:image/png;base64,"+png.toString("base64")); assert.equal(reads,1);
 await assert.rejects(loadOriginalBrandLogo(ad,"short",owner,{...storage,list:async()=>({data:null,error:Error("offline")})})); assert.equal(reads,1);
 assert.equal(await loadOriginalBrandLogo(undefined,"short",owner,storage),undefined);assert.equal(reads,1);
});
test("LLM instructions do not contain private original asset identifiers",()=>{
 const text=productionProfileInstructions(ad,"short");
 assert.ok(text.includes("NUNCA"));assert.ok(text.includes("datos atribuidos"));assert.ok(!text.includes(owner));assert.ok(!text.includes(ad.brand!.logo!.sha256));
 assert.equal(productionProfileInstructions(undefined,"short"),"");
 assert.ok(productionProfileInstructions({category:"documentary_education",focus:"education"},"long_form").includes("EDUCACIÓN"));
});
test("unsupported numeric advertising claims fail instead of a silent corrective paid retry",()=>{
 assert.deepEqual(productionProfileIssues(ad,"Garantía de 2 años"),[]);
 assert.equal(productionProfileIssues(ad,"90% de descuento").length,1);
});
test("absent profile preserves legacy prompt fingerprints and cost estimate",()=>{
 const input={topic:"Naturaleza",style:"Documental",durationSeconds:60};
 assert.deepEqual(JSON.stringify(buildScriptRequest(input).paramsFor(buildScriptRequest(input).contentFor(1,0))),JSON.stringify(buildScriptRequest({...input,productionProfile:undefined}).paramsFor(buildScriptRequest(input).contentFor(1,0))));
 assert.equal(scriptGenerationCeilingUsd(input),scriptGenerationCeilingUsd({...input,productionProfile:undefined}));
 const own={scenes:["Texto original."],style:"Documental",durationSeconds:60};
 assert.deepEqual(JSON.stringify(buildOwnScriptRequest(own).paramsFor(buildOwnScriptRequest(own).contentFor(1,0))),JSON.stringify(buildOwnScriptRequest({...own,productionProfile:undefined}).paramsFor(buildOwnScriptRequest(own).contentFor(1,0))));
});
test("profile is included in each attempted paid request and its pre-spend ceiling",()=>{
 const input={topic:"Naturaleza",style:"Documental",durationSeconds:60};
 const profiled={...input,productionProfile:ad};
 assert.ok(JSON.stringify(buildScriptRequest(profiled).paramsFor(buildScriptRequest(profiled).contentFor(1,0))).includes("PUBLICIDAD"));
 assert.ok(scriptGenerationCeilingUsd(profiled)>scriptGenerationCeilingUsd(input));
});

test("profile is part of the production intent; canonical retries cannot mix categories", async()=>{
 const { requestIdForSubmission } = await import("./submission-key");
 const form=new FormData();form.set("mode","visual");form.set("topic","Naturaleza");
 const legacy=(await requestIdForSubmission(owner,form)).requestId;
 form.set("production_profile",JSON.stringify({category:"shorts"}));
 const shorts=(await requestIdForSubmission(owner,form)).requestId;
 assert.notEqual(shorts,legacy);assert.equal((await requestIdForSubmission(owner,form)).requestId,shorts);
 form.set("production_profile",JSON.stringify({category:"documentary_education",focus:"education"}));
 assert.notEqual((await requestIdForSubmission(owner,form)).requestId,shorts);
});
test("production pipeline rejects a non-owner before claim, ledger or any provider", async()=>{
 const { runEpisode } = await import("../podcast/v3/pipeline");
 const saved=process.env.INTERNAL_PRODUCTION_OWNER_USER_ID;process.env.INTERNAL_PRODUCTION_OWNER_USER_ID=owner;
 let claims=0;
 const ctx={owner:other,episode:owner,dir:"/tmp/ultra-no-work-must-start",authorizedUsd:0,
  providers:{tts:{label:"real adapter (untested live)"}},ledger:{},guard:{acquire:async()=>{claims++;return true;},release:async()=>{}}} as unknown as Parameters<typeof runEpisode>[1];
 try {await assert.rejects(runEpisode({} as Parameters<typeof runEpisode>[0],ctx),/PODCAST_OWNER_REQUIRED/);assert.equal(claims,0);}
 finally {if(saved===undefined)delete process.env.INTERNAL_PRODUCTION_OWNER_USER_ID;else process.env.INTERNAL_PRODUCTION_OWNER_USER_ID=saved;}
});

test("persisted readiness and scene editing retain the same profile and financial controls",async()=>{
 const {readFileSync}=await import("node:fs");
 const readiness=readFileSync("src/app/api/generate/[id]/readiness/route.ts","utf8");
 const scene=readFileSync("src/app/api/generate/[id]/script/regenerate-scene/route.ts","utf8");
 assert.match(readiness,/long_form_production_plan, audiovisual_direction/);
 assert.match(scene,/resolveProductionProfile\(videoRequest.audiovisual_direction\?\.productionProfile, "short", user.id\)/);
 assert.match(scene,/scriptProvider.regenerateScene\(\{\s*productionProfile/);
 assert.match(scene,/assertCanGenerate/);assert.match(scene,/sceneRegenerationsMax/);assert.match(scene,/productionProfileIssues/);
});

test("disposable E2E schema matches the existing production context column, guarded against production",async()=>{
 const {readFileSync}=await import("node:fs");const seed=readFileSync("scripts/harness/e2e/infra/seed-config.sql","utf8");
 assert.match(seed,/current_database\(\) not in \('atomivid', 'atomivid_sa', 'atomivid_cierre'\)/);assert.match(seed,/inet_server_addr\(\)/);
 assert.match(seed,/add column if not exists audiovisual_direction jsonb/);
 assert.ok(seed.indexOf("raise exception")<seed.indexOf("alter table public.video_requests"));
 const setup=readFileSync("scripts/harness/e2e/infra/setup.sh","utf8");
 assert.match(setup,/COMMON="INTERNAL_PRODUCTION_OWNER_USER_ID=\$OWNER_ID/);
});

test("a digest and valid image header never substitute for a successful full decode",async()=>{
 const corrupt=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6cWsAAAAASUVORK5CYII=","base64");
 await assert.rejects(assertOriginalLogoDecodes(corrupt),/decodificar/);
 await assertOriginalLogoDecodes(png);
});
