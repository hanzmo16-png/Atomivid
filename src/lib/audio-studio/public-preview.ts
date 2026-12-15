/** Bounded MP3 header evidence only. Does not certify decoding, playback or whole-file integrity. */
export async function verifyMp3Preview(response: Response): Promise<void> {
 const reader=response.body?.getReader();
 try {
  const mime=response.headers.get("content-type")?.split(";",1)[0].trim().toLowerCase();
  const range=/^bytes 0-(\d+)\/(\d+)$/.exec(response.headers.get("content-range")??"");
  const size=range?Number(range[1])+1:0,total=range?Number(range[2]):0;
  if(response.status!==206||!["audio/mpeg","audio/mp3"].includes(mime??"")||!reader
   ||!Number.isSafeInteger(size)||size<4||size>1024||!Number.isSafeInteger(total)||total<size)
   throw Error("Preview media headers unverified");
  const declared=response.headers.get("content-length");
  if(declared!==null&&Number(declared)!==size)throw Error("Preview length mismatch");
  const bytes=new Uint8Array(size);let length=0;
  while(length<size){
   const chunk=await reader.read();
   if(chunk.done||!chunk.value.length||length+chunk.value.length>size)throw Error("Preview truncated or oversized");
   bytes.set(chunk.value,length);length+=chunk.value.length;
  }
  let header=false;
  for(let i=0;i<=length-4;i++){
   const a=bytes[i+1],b=bytes[i+2],c=bytes[i+3];
   if(bytes[i]===0xff&&(a&0xe0)===0xe0&&(a&0x18)!==0x08&&(a&0x06)!==0
    &&(b&0xf0)!==0&&(b&0xf0)!==0xf0&&(b&0x0c)!==0x0c&&(c&3)!==2){header=true;break;}
  }
  if(!header)throw Error("Preview MPEG audio header unverified");
 } finally { await reader?.cancel().catch(()=>{}); }
}
