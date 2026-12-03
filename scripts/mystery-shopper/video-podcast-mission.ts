/** #320: guarded audiovisual UI runner; no provider SDK, direct mutation or paid retry. */
import path from 'node:path';
import {verifyIntegralQuote} from '../../src/lib/mystery-shopper/v3/integral-campaign-quote';
import {createHash} from 'node:crypto';
import type {RealCtx} from './real-missions';
import {campaign320SpendGate,acceptRealVideoPodcast} from '../../src/lib/mystery-shopper/v3/campaign-320-adapters';
import {measureVideo} from './av-check';
export type StudioQuote={fingerprint:string;ceilingUsd:number;durationSeconds:number;allStagesVerified:boolean;servedSha:string;integralQuote:unknown;lipSyncRequired:boolean};
export async function runVideoPodcastReal(c:RealCtx):Promise<void>{
 const p=c.page;const opened=await c.step('Abrir Podcast audiovisual sin crear trabajos',async()=>{
  const r=await c.goto('/dashboard/podcast');
  if(r.httpStatus!==200||new URL(p.url()).pathname==='/login')return {state:'BLOCKED',detail:'No hay sesión o acceso al estudio.'};
  await p.getByTestId('podcast-wizard').waitFor({state:'visible',timeout:15000});
  return {state:'PASS',detail:'Asistente accesible; no se creó episodio.'};
 });if(opened.state!=='PASS')return;
 if(!c.real){await c.step('Generación audiovisual no autorizada en modo gratuito',async()=>({state:'BLOCKED',detail:'Sin crear episodio, reservas, autorizaciones ni llamadas pagadas.'}));return;}
 // A selected draft or display estimate alone is not a full execution quote.
 const read=c.readVideoPodcastQuote;const received=read?await read().catch(()=>null):null;
 const quote=(()=>{try{return received?structuredClone(received):null;}catch{return null;}})();
 if(!quote||!quote.allStagesVerified||!Number.isFinite(quote.ceilingUsd)||quote.ceilingUsd<=0||quote.ceilingUsd>3||!Number.isFinite(quote.durationSeconds)||quote.durationSeconds<=0||!/^[a-f0-9]{64}$/.test(quote.fingerprint)){
  await c.step('Cotización integral audiovisual',async()=>({state:'BLOCKED',detail:'Falta cotización completa ligada al borrador; no se genera.'}));return;
 }
 const fresh=()=>{try{const integral=verifyIntegralQuote(quote.integralQuote,'video-podcast',quote.servedSha,quote.fingerprint,Date.now());return integral.state==='QUOTED'&&integral.maximumUsd!==null&&integral.maximumUsd<=quote.ceilingUsd;}catch{return false;}};
 if(!fresh()){c.setHumanGate('Cotización integral no verificable; sin reserva.');return;}
 let frozenHash:string;try{frozenHash=createHash('sha256').update(JSON.stringify(quote)).digest('hex');}catch{c.setHumanGate('Cotización no serializable; sin reserva.');return;}
 const same=(value:unknown)=>{try{return value!==null&&createHash('sha256').update(JSON.stringify(value)).digest('hex')===frozenHash;}catch{return false;}};
 const uiCapMatches=async()=>{try{const text=String(await p.getByLabel('Autorizo el cargo',{exact:true}).locator('..').innerText({timeout:5000})).replace(/\s+/g,' ').trim();const match=/^Autorizo generar este episodio con un cargo máximo de USD (\d+\.\d{2})\.$/.exec(text);return !!match&&Number(match[1])===quote.ceilingUsd;}catch{return false;}};
 if(!await uiCapMatches()){c.setHumanGate('El tope visible no coincide con la cotización; sin reserva.');return;}
 const allowed=async()=>c.killSwitch?.()===true&&!!c.ledger?.stopped&&!await c.ledger.stopped().catch(()=>true);
 const state=await c.ledger?.state().catch(()=>null)??null;
 const guard=campaign320SpendGate('video-podcast',{real:c.real,killSwitch:c.killSwitch?.()===true,stopped:!await allowed(),ledger:state,amountUsd:quote.ceilingUsd,runCapUsd:c.runCapUsd??0,runCommittedUsd:0});
 if(!guard.ok||!c.ledger){c.setHumanGate(guard.reason);return;}
 const before=read?await read().catch(()=>null):null;
 if(!same(before)){c.setHumanGate('La configuración cambió; no se autoriza.');return;}
 const key=`${c.jobId}-video-podcast`;const reserved=await c.ledger.reserve({key,module:'video-podcast',jobId:c.jobId,reservedUsd:quote.ceilingUsd,at:new Date().toISOString()});
 if(!reserved.ok){c.setHumanGate(reserved.reason);return;}
 // One click only. Unknown outcomes retain the reservation; no invented settlement or automatic retry.
 if(!await allowed()){c.setHumanGate('STOP antes del cargo; reserva preservada.');return;}
 const latest=read?await read().catch(()=>null):null;
 if(!same(latest)||!fresh()||!await uiCapMatches()){c.setHumanGate('Cotización cambió después de reservar; reserva preservada.');return;}
 await p.getByLabel('Autorizo el cargo',{exact:true}).check();
 if(!await allowed()){c.setHumanGate('STOP antes de generar; sin reintento.');return;}
 if(!fresh()||!await uiCapMatches()){c.setHumanGate('El tope o la vigencia cambió antes del clic; reserva preservada.');return;}
 try{
  await p.getByRole('button',{name:'Generar episodio',exact:true}).click();
  const player=p.getByTestId('wizard-player');await player.waitFor({state:'visible',timeout:25*60_000});
  const link=p.getByTestId('wizard-download-mp4');const [download]=await Promise.all([p.waitForEvent('download',{timeout:60000}),link.click()]);
  const file=path.join(c.out,`video-podcast-${c.jobId.replace(/[^a-zA-Z0-9_-]/g,'_')}.mp4`);await download.saveAs(file);
  const m=await measureVideo(file,{ffprobe:c.ffprobe,ffmpeg:c.ffmpeg});
  const verdict=acceptRealVideoPodcast({durationSeconds:m.durationSeconds,width:m.video?.width??null,height:m.video?.height??null,audioTracks:m.audio?1:0,decodeErrors:m.decodeOk?m.decodeErrors:['decode failed'],lipSyncMeasured:false,lipSyncPass:null},quote.durationSeconds);
  c.media.push(await c.probe(file,quote.durationSeconds,null));
  await c.step('Aceptación de archivo audiovisual',async()=>({state:verdict.ok?'PASS':'BLOCKED',detail:verdict.ok?'Archivo validado.':verdict.reasons.join('; ')}));
  c.setHumanGate('Gasto real y sincronía perceptual requieren evidencia; reserva sin liquidar.');
 }catch{c.setHumanGate('Resultado audiovisual incierto; no reintentar ni liquidar con una estimación.');}
}
