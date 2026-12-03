import { createClient } from '@/lib/supabase/server';
import { createServiceClient } from '@/lib/supabase/service';
import { readResourceSentinel } from '@/lib/supply/sentinel-server';
import { productionContextResponse } from '@/lib/mystery-shopper/quality-loop/production-context';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export async function GET() {
 const client=await createClient();
 return productionContextResponse({
  user:async()=>{const {data,error}=await client.auth.getUser();return error?null:data.user??null;},
  // Session RLS AND explicit ownership; no privileged query of client projects.
  rows:async userId=>{
   const {data,error}=await client.from('video_requests')
    .select('id,user_id,mode,status,render_attempts,render_started_at,long_form_confirmed_at,long_form_production_plan,script_json')
    .eq('user_id',userId).eq('status','processing').eq('mode','long_form').order('created_at',{ascending:false}).limit(4);
   if(error)throw Error('CONTEXT_READ_FAILED');return data;
  },
  // Additional product context, SELECT only. The service query is confined to the authenticated QA owner's immutable audio prefix.
  selectionRows:async userId=>{
   const [reels,audio,studio]=await Promise.allSettled([
    client.from('video_requests').select('id,user_id,mode,status,render_attempts,render_started_at,reel_image_source')
     .eq('user_id',userId).eq('mode','visual').eq('status','processing').order('created_at',{ascending:false}).limit(2),
    createServiceClient().from('pi_audio_supply_authorizations').select('auth_ref,project_key,attempt,facts,status,created_at')
     .like('project_key',`audio:${userId}:%`).eq('status','ACTIVE').gte('created_at',new Date(Date.now()-12*3600_000).toISOString()).order('created_at',{ascending:false}).limit(2),
    client.from('podcast_studio_episodes').select('id,user_id,mode,status,authorized_at,run_started_at,updated_at,spec_version:spec->>version,spec_mode:spec->>mode,visual_provider:spec->visual->>provider,output:spec->>output')
     .eq('user_id',userId).eq('status','generating').order('created_at',{ascending:false}).limit(2),
   ]);
   const data=(r:PromiseSettledResult<{data:unknown;error:unknown}>)=>r.status==='fulfilled'&&!r.value.error?r.value.data:null;
   return {reels:data(reels),audio:data(audio),studio:data(studio)};
  },
  resources:()=>readResourceSentinel(createServiceClient()),sha:process.env.VERCEL_GIT_COMMIT_SHA,
 });
}
