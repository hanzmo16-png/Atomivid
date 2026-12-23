import test from "node:test";
import assert from "node:assert/strict";
import { clearReelRecovery, readReelRecovery, saveReelRecovery } from "./draft-key";

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
    removeItem: (k: string) => { map.delete(k); },
    keys: () => [...map.keys()],
  };
}

const OWNER_A = "11111111-1111-4111-8111-111111111111";
const OWNER_B = "22222222-2222-4222-8222-222222222222";
const REF_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

test("save/read/clear Reel recovery isolates entries by owner UUID and tab ref", () => {
  const storage = memoryStorage();
  const form = new FormData();
  form.set("topic", "Cómo entrenar disciplina diaria");
  form.set("duration_seconds", "30");
  form.set("style", "Motivacional");
  form.set("language", "es");
  form.set("ignored_secret", "never-store-this");

  assert.equal(saveReelRecovery(storage, OWNER_A, REF_1, form), true);
  const restored = readReelRecovery(storage, OWNER_A, REF_1);
  assert.deepEqual(restored, {
    topic: "Cómo entrenar disciplina diaria",
    duration_seconds: "30",
    style: "Motivacional",
    language: "es",
  });
  assert.equal(readReelRecovery(storage, OWNER_B, REF_1), null);
  assert.equal(clearReelRecovery(storage, OWNER_A, REF_1), true);
  assert.equal(readReelRecovery(storage, OWNER_A, REF_1), null);
});

test("saveReelRecovery rejects invalid UUIDs and oversized fields", () => {
  const storage = memoryStorage();
  const form = new FormData();
  form.set("topic", "Idea válida");
  assert.equal(saveReelRecovery(storage, "not-a-uuid", REF_1, form), false);
  assert.equal(saveReelRecovery(storage, OWNER_A, "bad-ref", form), false);

  form.set("own_script_text", "x".repeat(30_001));
  assert.equal(saveReelRecovery(storage, OWNER_A, REF_1, form), false);
});
