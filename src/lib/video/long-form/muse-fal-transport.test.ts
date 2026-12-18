import test from 'node:test';
import assert from 'node:assert/strict';
import { museFalTransport } from './muse-fal-transport';
import { MUSE_PILOT } from './muse-pilot';
const image={prompt:'scene',aspect_ratio:'16:9',num_images:1 as const,output_format:'jpeg' as const};
test('real transport validates exact price, uses no-retry and provider ID, downloads bytes and reconciles',async()=>{
  let paid=0, assets=0;
  const fetcher:typeof fetch=async(input,init)=>{
    const u=String(input);
    if(u.includes('/pricing/estimate'))return Response.json({currency:'USD',status:'complete',confidence:'exact',pricing:'account',cost_total:'0.010000000',cost_subtotal:'0.01',items:[{endpoint_id:MUSE_PILOT.imageEndpoint,status:'complete'}]});
    if(init?.method==='POST'){paid++;assert.equal((init.headers as Record<string,string>)['X-Fal-No-Retry'],'1');return Response.json({request_id:'request-123'});}
    if(u.endsWith('/status'))return Response.json({status:'COMPLETED'});
    if(u.includes('/billing-events'))return Response.json({billing_events:[{request_id:'request-123',cost_total:'0.01'}],has_more:false});
    if(u.includes('.fal.media/')){assert.equal(init?.headers,undefined);return new Response(new Uint8Array([1,2,3]),{headers:{'content-type':'image/jpeg'}});}
    return Response.json({images:[{url:'https://v3.fal.media/a.jpg'}]});
  };
  const t=museFalTransport({apiKey:'test',billingKey:'test-admin',fetcher,persistAsset:async()=>{assets++}});
  assert.equal(await t.estimateExact(MUSE_PILOT.imageEndpoint,image),1);
  const req=await t.submitOnce(MUSE_PILOT.imageEndpoint,image);
  const r=await t.collect(MUSE_PILOT.imageEndpoint,req.requestId);
  assert.equal(r.actualCents,1);assert.equal(r.sha256.length,64);assert.equal(paid,1);assert.equal(assets,1);
});
test('refuses unsupported endpoint, media host and inexact estimate before paid send',async()=>{
  const t=museFalTransport({apiKey:'test',billingKey:'test-admin',fetcher:async()=>Response.json({status:'partial'}),persistAsset:async()=>{}});
  await assert.rejects(t.estimateExact(MUSE_PILOT.imageEndpoint,image),/PRICE_UNVERIFIED/);
  await assert.rejects(t.submitOnce('other/model',image),/ENDPOINT_UNAPPROVED/);
  await assert.rejects(t.submitOnce(MUSE_PILOT.videoEndpoint,{prompt:'scene',aspect_ratio:'16:9',duration:10,resolution:'720p',image_url:'https://example.com/image'}),/HOST_REFUSED/);
});
