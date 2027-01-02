// Offline test double: closed routes, no credentials and no real provider/network calls.
import { VOICE_PRESETS } from "../../../src/lib/audio-studio/model.ts";
const map = Object.fromEntries(VOICE_PRESETS.map((p,i)=>[p.id,`fixturevoice${String(i).padStart(12,"0")}`]));
process.env.ELEVENLABS_API_KEY = "OFFLINE_FIXTURE";
process.env.AUDIO_STUDIO_ELEVENLABS_VOICES = Object.entries(map).map(([k,v])=>`${k}=${v}`).join(",");
globalThis.fetch = async (url) => {
 const u=String(url);
 if(u==="https://api.elevenlabs.io/v1/voices")return Response.json({voices:VOICE_PRESETS.map(p=>({voice_id:map[p.id],name:p.label,category:"premade",preview_url:`https://preview.invalid/${p.id}`}))});
 if(u==="https://api.elevenlabs.io/v1/models")return Response.json(["eleven_multilingual_v2","eleven_v4_turbo"].map(model_id=>({model_id,can_do_text_to_speech:true,languages:[{language_id:"es"},{language_id:"en"}]})));
 if(u.startsWith("https://preview.invalid/")){
  if(process.env.PREVIEW_FIXTURE_FETCH_FAIL_BRIAN==="1"&&u.endsWith("brian"))throw Error("private upstream detail https://preview.invalid/not-for-logs");
  const bytes=new Uint8Array(1024);bytes.set([0xff,0xfb,0x90,0x64]);
  const bad=process.env.PREVIEW_FIXTURE_REJECT_ALICE==="1"&&u.endsWith("alice");
  return new Response(bytes,{status:206,headers:{"content-type":bad?"text/plain":"audio/mpeg","content-range":"bytes 0-1023/50000","content-length":"1024"}});
 }
 throw Error("OFFLINE_FIXTURE_FORBIDS_OTHER_REQUESTS");
};
