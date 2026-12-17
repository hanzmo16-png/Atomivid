import test from "node:test";
import assert from "node:assert/strict";
import { verifyDeliverableMp4, DeliverableUnverifiedError } from "./deliverable-check";
const expected={width:1080,height:1920,fps:30,durationSeconds:30,requireAudio:true};
function probe(overrides:Record<string,unknown>={},audio=true) {return async()=>JSON.stringify({format:{duration:"30"},streams:[{codec_type:"video",codec_name:"h264",width:1080,height:1920,nb_frames:"900",avg_frame_rate:"30/1",...overrides},...(audio?[{codec_type:"audio",codec_name:"aac"}]:[])]});}
test("strict Reel acceptance refuses missing narration, wrong geometry and wrong frame rate",async()=>{
 for(const [raw,reason] of [[probe({},false),"no audio stream"],[probe({width:1920,height:1080}),"resolution mismatch"],[probe({avg_frame_rate:"24/1"}),"frame rate mismatch"]] as const){await assert.rejects(verifyDeliverableMp4("fixture",{probe:raw,expected}),e=>e instanceof DeliverableUnverifiedError&&e.reason===reason);}
});
test("strict acceptance verifies final duration, while legacy caller contract is unchanged",async()=>{
 await assert.rejects(verifyDeliverableMp4("fixture",{probe:probe(),expected:{...expected,durationSeconds:60}}),/duration mismatch/);
 const legacy=await verifyDeliverableMp4("fixture",{probe:probe({},false)});assert.equal(legacy.hasAudio,false);
});
test("strict acceptance decodes once; an incomplete check never becomes PASS",async()=>{
 let calls=0;const ok=await verifyDeliverableMp4("fixture",{probe:probe(),expected,decode:async()=>{calls++;}});assert.equal(ok.hasAudio,true);assert.equal(calls,1);
 await assert.rejects(verifyDeliverableMp4("fixture",{probe:probe(),expected,decode:async()=>{throw new Error("truncated packet");}}),/full decode/);
});
test("native FFmpeg: complete audio/video passes; a black export and missing audio never complete",async()=>{
 const {default:ffmpeg}=await import("@ffmpeg-installer/ffmpeg");const {execFileSync}=await import("node:child_process");const fs=await import("node:fs");const path=await import("node:path");const {tmpdir}=await import("node:os");const dir=fs.mkdtempSync(path.join(tmpdir(),"reel-strict-"));
 const contract={width:320,height:240,fps:30,durationSeconds:3,requireAudio:true,videoCodec:"h264"};
 try {
  for(const color of ["blue","black"]){const out=path.join(dir,color+".mp4");execFileSync(ffmpeg.path,["-v","error","-f","lavfi","-i",`color=c=${color}:s=320x240:r=30:d=3`,"-f","lavfi","-i","sine=frequency=440:sample_rate=48000","-t","3","-c:v","libx264","-pix_fmt","yuv420p","-c:a","aac","-shortest",out]);
   if(color==="blue")assert.equal((await verifyDeliverableMp4(out,{expected:contract})).hasAudio,true);
   else await assert.rejects(verifyDeliverableMp4(out,{expected:contract}),/full decode or black interval/);
  }
  const silent=path.join(dir,"no-audio.mp4");execFileSync(ffmpeg.path,["-v","error","-f","lavfi","-i","color=c=blue:s=320x240:r=30:d=3","-an","-c:v","libx264","-pix_fmt","yuv420p",silent]);await assert.rejects(verifyDeliverableMp4(silent,{expected:contract}),/no audio stream/);
 } finally {fs.rmSync(dir,{recursive:true,force:true});}
});
