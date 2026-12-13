/** Private evidence wrapper for the EXISTING non-billable QA preflight only. */
import {constants} from 'node:fs';
import {mkdir,readdir,open,writeFile,lstat,realpath} from 'node:fs/promises';
import {resolve,relative,join} from 'node:path';
import {tmpdir} from 'node:os';
import {createPublicKey,createHash,randomBytes,createCipheriv,publicEncrypt} from 'node:crypto';
import {spawn} from 'node:child_process';
import {pathToFileURL} from 'node:url';
export const MAX_BYTES=12*1024*1024;
const AAD=Buffer.from('ATOMIVID-QA-OWNER-EVIDENCE-v1');
const allowed=new Set(['qa-preflight.json','authenticated-readonly.json','reels-412.png','video-podcast-412.png','longform-412.png','audio-412.png']);
const ignored=/^(preflight|readonly)\.(stdout|stderr)\.log$/;
export function publicKey(pem){
 if(typeof pem!=='string'||!pem.startsWith('-----BEGIN PUBLIC KEY-----')||pem.includes('PRIVATE KEY'))throw new Error('PUBLIC_KEY_REQUIRED');
 const key=createPublicKey(pem);if(key.asymmetricKeyType!=='rsa'||key.asymmetricKeyDetails.modulusLength<3072)throw new Error('RSA_3072_REQUIRED');return key;
}
export function paths(env){
 const root=resolve(env.RUNNER_TEMP||tmpdir()),input=resolve(env.MS_OUT_DIR||join(root,'qa-preflight')),rel=relative(root,input);
 if(!/^[A-Za-z0-9_-]+$/.test(rel))throw new Error('PRIVATE_OUTPUT_OUTSIDE_RUNNER_TEMP');
 return{root,input,output:join(root,'qa-owner-sealed')};
}
async function privateDirectory(env){
 const p=paths(env);
 try{const stat=await lstat(p.input);if(stat.isSymbolicLink()||!stat.isDirectory())throw new Error('PRIVATE_DIRECTORY_REQUIRED');}
 catch(error){if(error.code!=='ENOENT')throw error;await mkdir(p.input,{mode:0o700});}
 const root=await realpath(p.root),input=await realpath(p.input);
 if(!/^[A-Za-z0-9_-]+$/.test(relative(root,input)))throw new Error('PRIVATE_DIRECTORY_REQUIRED');
 return p;
}
export function encryptBundle(bundle,pem){
 const key=publicKey(pem),secret=randomBytes(32),iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',secret,iv);cipher.setAAD(AAD);
 const ciphertext=Buffer.concat([cipher.update(JSON.stringify(bundle)),cipher.final()]);
 return{version:1,algorithm:'RSA-OAEP-SHA256/AES-256-GCM',publicKeySha256:createHash('sha256').update(pem).digest('hex'),encryptedKey:publicEncrypt({key,oaepHash:'sha256'},secret).toString('base64'),iv:iv.toString('base64'),tag:cipher.getAuthTag().toString('base64'),ciphertext:ciphertext.toString('base64')};
}
export async function seal(env){
 publicKey(env.MS_EVIDENCE_PUBLIC_KEY);const{input,output}=await privateDirectory(env);const files=[];let bytes=0;
 for(const entry of await readdir(input,{withFileTypes:true})){
  if(ignored.test(entry.name))continue;
  if(!entry.isFile()||entry.isSymbolicLink()||!allowed.has(entry.name))throw new Error('UNEXPECTED_PRIVATE_OUTPUT');
  const handle=await open(join(input,entry.name),constants.O_RDONLY|constants.O_NOFOLLOW);
  try{const stat=await handle.stat();if(!stat.isFile()||stat.size>MAX_BYTES-bytes)throw new Error('EVIDENCE_TOO_LARGE');const content=await handle.readFile();bytes+=content.length;if(bytes>MAX_BYTES)throw new Error('EVIDENCE_TOO_LARGE');files.push({name:entry.name,sha256:createHash('sha256').update(content).digest('hex'),content:content.toString('base64')});}finally{await handle.close();}
 }
 if(!files.length)throw new Error('NO_EVIDENCE');
 const envelope=encryptBundle({scope:'AUTHENTICATED_READ_ONLY_NOT_COMMERCIAL_GENERATION',files},env.MS_EVIDENCE_PUBLIC_KEY),body=JSON.stringify(envelope);
 if(Buffer.byteLength(body)>24*1024*1024)throw new Error('SEALED_OUTPUT_TOO_LARGE');
 await mkdir(output,{recursive:true,mode:0o700});await writeFile(join(output,'sealed-evidence.json'),body,{mode:0o600});
 return{sealed:true,files:files.length,bytes,publicKeySha256:envelope.publicKeySha256};
}
export async function assertQaTarget(env,fetchImpl=fetch){
 const url=new URL(env.NEXT_PUBLIC_SUPABASE_URL||'');
 if(url.origin!=='https://msyxczcdjhbednmfzxqq.supabase.co'||url.username||url.password)throw new Error('PRODUCTION_PROJECT_MISMATCH');
 const r=await fetchImpl('https://atomicvid.app/api/build-info',{signal:AbortSignal.timeout(15000)});
 if(!r.ok||(await r.json()).sha!=='bec0c12693f8700b2e4fdb93c731336c461a8e86')throw new Error('PRODUCTION_SHA_CHANGED');
}
export async function runFixed(phase,env){
 publicKey(env.MS_EVIDENCE_PUBLIC_KEY);await assertQaTarget(env);const{input}=await privateDirectory(env);
 const name=phase==='preflight'?'qa-preflight.ts':phase==='readonly'?'qa-authenticated-readonly.ts':null;if(!name)throw new Error('FIXED_PHASE_REQUIRED');
 const stdout=await open(join(input,phase+'.stdout.log'),constants.O_WRONLY|constants.O_CREAT|constants.O_TRUNC|constants.O_NOFOLLOW,0o600),stderr=await open(join(input,phase+'.stderr.log'),constants.O_WRONLY|constants.O_CREAT|constants.O_TRUNC|constants.O_NOFOLLOW,0o600);
 try{return await new Promise((done,reject)=>{const child=spawn(process.execPath,['--import','tsx','scripts/mystery-shopper/'+name],{env,stdio:['ignore',stdout.fd,stderr.fd]});child.once('error',()=>reject(new Error('CHILD_START_FAILED')));child.once('exit',(code,signal)=>done(signal?3:(code??3)));});}finally{await stdout.close();await stderr.close();}
}
async function main(){
 const phase=process.argv[2];
 if(phase==='validate'){publicKey(process.env.MS_EVIDENCE_PUBLIC_KEY);paths(process.env);console.log('Sealed evidence configuration valid');}
 else if(phase==='seal')console.log(JSON.stringify(await seal(process.env)));
 else if(phase==='preflight'||phase==='readonly'){const code=await runFixed(phase,process.env);console.log(JSON.stringify({phase,exitCode:code,privateOutputExported:false}));process.exitCode=code;}
 else throw new Error('FIXED_PHASE_REQUIRED');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)main().catch(()=>{console.error('Owner QA phase failed; private output was not printed or exported in plaintext');process.exitCode=3;});
