import { test } from "node:test";
import assert from "node:assert/strict";
import { hideFailed, isHidden, readHidden, visibilityKey, visibilityStore } from "./library-visibility";
const a = "request:11111111-1111-4111-8111-111111111111";
const b = "script:22222222-2222-4222-8222-222222222222";
const c = "request:33333333-3333-4333-8333-333333333333";
test("hide one or several failed items immediately, without hiding running/completed/unknown items", () => {
  const result = hideFailed([], [a, b, c, "unknown"], [{ key:a, failed:true }, { key:b, failed:true }, { key:c, failed:false }]);
  assert.deepEqual(result, [a,b]);
  assert.equal(isHidden(a, true, result), true);
  assert.equal(isHidden(a, false, result), false, "a recovered project always reappears");
  assert.deepEqual(hideFailed(result, [a], [{ key:a, failed:true }]), result);
});
test("malformed local data is bounded and ignored; no user content or title is stored", () => {
  for (const raw of ["broken", "null", "{}", '"text"']) assert.deepEqual(readHidden(raw), []);
  assert.deepEqual(readHidden(JSON.stringify([a,a,4,null,"<script>","a private title"])), [a]);
  assert.notEqual(visibilityKey("ownerA"), visibilityKey("ownerB"));
});
test("preference survives reload and is isolated per account; restore never deletes anything", () => {
  const data = new Map<string,string>(); const storage = { getItem:(k:string)=>data.get(k) ?? null, setItem:(k:string,v:string)=>{data.set(k,v);} };
  const first = visibilityStore(visibilityKey("A"), () => storage);
  assert.equal(first.serverSnapshot().ready,false);
  assert.equal(first.snapshot(), first.snapshot(), "external-store snapshot must be stable");
  first.save([a]);
  assert.deepEqual(visibilityStore(visibilityKey("A"), () => storage).snapshot().hidden,[a]);
  assert.deepEqual(visibilityStore(visibilityKey("B"), () => storage).snapshot().hidden,[]);
  first.save([]); assert.deepEqual(first.snapshot().hidden,[]);
});
test("quota/permission errors preserve session-only hide with explicit nonpersistent status", () => {
  const store = visibilityStore("A", () => ({getItem:()=>"[]",setItem:()=>{throw new Error("quota");}}));
  store.save([a]); assert.deepEqual(store.snapshot().hidden,[a]); assert.equal(store.snapshot().persistent,false);
  const denied = visibilityStore("B", () => {throw new Error("denied");});
  denied.save([b]); assert.deepEqual(denied.snapshot().hidden,[b]); assert.equal(denied.snapshot().persistent,false);
});
test("storage refresh and same-page writes notify subscribers; unsubscribe stops updates", () => {
  const data = new Map<string,string>(); const store = visibilityStore("A", () => ({getItem:k=>data.get(k)??null,setItem:(k,v)=>{data.set(k,v);}}));
  let events = 0; const off = store.subscribe(()=>events++);
  store.save([a]); data.set("A",JSON.stringify([b])); store.refresh();
  assert.equal(events,2); assert.deepEqual(store.snapshot().hidden,[b]);
  off(); store.save([]); assert.equal(events,2);
});
