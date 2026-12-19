import { test } from "node:test";
import assert from "node:assert/strict";

test("private Reel recovery keeps exact fields, excludes files/credentials, and isolates accounts", async () => {
  const { saveReelRecovery, readReelRecovery } = await import("./draft-key");
  const rows=new Map<string,string>();const storage={getItem:(k:string)=>rows.get(k)??null,setItem:(k:string,v:string)=>{rows.set(k,v);},removeItem:(k:string)=>{rows.delete(k);}};
  const owner="11111111-1111-4111-8111-111111111111",other="22222222-2222-4222-8222-222222222222",ref="33333333-3333-4333-8333-333333333333";
  const form=new FormData();for(const [k,v] of Object.entries({topic:"Marca privada",language:"en",style:"Educativo",duration_seconds:"60",own_script_text:"Texto original",script_choice:"own",repeat_intent:"on",repeat_request_token:ref,access_token:"NEVER",production_profile:'{"brand":"NEVER"}'}))form.set(k,v);
  assert.equal(saveReelRecovery(storage,owner,ref,form),true);
  const restored=readReelRecovery(storage,owner,ref)!;assert.equal(restored.topic,"Marca privada");assert.equal(restored.repeat_request_token,ref);assert.equal(restored.own_script_text,"Texto original");assert.equal(restored.duration_seconds,"60");
  assert.equal(restored.access_token,undefined);assert.equal(restored.production_profile,undefined);assert.equal(readReelRecovery(storage,other,ref),null);assert.equal(readReelRecovery(storage,owner,"../bad"),null);
  rows.set([...rows.keys()][0],"{}");assert.equal(readReelRecovery(storage,owner,ref),null,"incomplete recovery never silently resets the form");
  form.set("own_script_text","x".repeat(30001));assert.equal(saveReelRecovery(storage,owner,ref,form),false,"overlong content is not silently dropped");form.set("own_script_text","Texto original");
  assert.equal(saveReelRecovery({ ...storage,setItem:()=>{throw new Error("quota");}},owner,ref,form),false);
});
