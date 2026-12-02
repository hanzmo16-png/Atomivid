/** Synthetic disposable harness ONLY. Script is persisted BEFORE computing its confirmed plan. */
import { createRequire } from 'node:module';
import { computeProductionPlan, REAL_LONG_FORM_PROVIDER_NAMES } from '../../../../src/lib/video/long-form/production-plan';
import { documentary180sFixture } from '../../../../src/lib/video/long-form/test-fixtures';
if(process.env.CONTEXT_E2E_ACK!=='SYNTHETIC_LOCAL_ONLY')throw Error('LOCAL_FIXTURE_ACK_REQUIRED');
const url=process.env.CONTEXT_E2E_PG_URL??'';
const parsed=new URL(url);
if(!['postgres:','postgresql:'].includes(parsed.protocol)||!['127.0.0.1','localhost'].includes(parsed.hostname)||parsed.port!=='55692'||parsed.pathname!=='/atomivid'||parsed.username!=='postgres'||parsed.password||parsed.search||parsed.hash)throw Error('DISPOSABLE_LOCAL_PG_REQUIRED');
const require=createRequire(import.meta.url);
const {Client}=require(process.env.HARNESS_PG_MODULE??'pg');
// Do not pass a connection string: pg query parameters can override its parsed hostname.
const db=new Client({host:'127.0.0.1',port:55692,database:'atomivid',user:'postgres'});
const id='77777777-7777-4777-8777-777777777777',owner='11111111-1111-4111-8111-111111111111';
async function main(){
 await db.connect();
 try{
  const existing=await db.query('SELECT user_id,topic FROM public.video_requests WHERE id=$1',[id]);
  if(existing.rows.length&&(existing.rows[0].user_id!==owner||existing.rows[0].topic!=='SYNTHETIC CONTEXT TEST'))throw Error('FIXTURE_ID_COLLISION');
  await db.query(`INSERT INTO public.video_requests(id,user_id,topic,style,duration_seconds,mode,status,render_attempts,render_started_at,long_form_confirmed_at,script_json)
   VALUES($1,$2,'SYNTHETIC CONTEXT TEST','cinematic',180,'long_form','processing',1,now(),now(),$3::jsonb)
   ON CONFLICT(id) DO UPDATE SET script_json=excluded.script_json,render_started_at=now(),long_form_confirmed_at=now(),status='processing'`,[id,owner,JSON.stringify(documentary180sFixture())]);
  const stored=(await db.query('SELECT script_json FROM public.video_requests WHERE id=$1 AND user_id=$2',[id,owner])).rows[0].script_json;
  const plan=computeProductionPlan({beats:stored.beats,topic:stored.topic,strategy:'balanced',providers:REAL_LONG_FORM_PROVIDER_NAMES,aiVideoEnabled:false});
  await db.query('UPDATE public.video_requests SET long_form_production_plan=$1::jsonb WHERE id=$2 AND user_id=$3',[JSON.stringify(plan),id,owner]);
  console.log('PASS synthetic persisted-script then confirmed-plan fixture');
 }finally{await db.end();}
}
main().catch(()=>{console.error('LOCAL_CONTEXT_FIXTURE_FAILED');process.exitCode=1;});
