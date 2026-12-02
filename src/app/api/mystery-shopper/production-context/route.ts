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
    .eq('user_id',userId).eq('status','processing').in('mode',['long_form','visual']).order('created_at',{ascending:false}).limit(4);
   if(error)throw Error('CONTEXT_READ_FAILED');return data;
  },
  resources:()=>readResourceSentinel(createServiceClient()),sha:process.env.VERCEL_GIT_COMMIT_SHA,
 });
}
