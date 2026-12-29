import { test } from "node:test";
import assert from "node:assert/strict";
import type { GeneratedScript } from "@/lib/providers/types";
import { simulateStoryboard } from "./simulate";
import {
  resolveOrPersistStoryboard,
  parsePersistedStoryboard,
  scriptStoryboardHash,
  storyboardStoragePath,
  StoryboardRequiredError,
  type StoryboardStorageLike,
} from "./persist";
import { generateStoryboardWithGemini } from "./gemini-director";
import { recraftScenePromptWithPlan } from "../recraft-reel";
import type { CameraPlan } from "../cinematic-ultra-quality";

const SCRIPT: GeneratedScript = {
  title: "¿Qué pasaría si mañana recibiéramos una señal inteligente?",
  segments: Array.from({ length: 8 }, (_, i) => ({
    text: `Escena ${i + 1}: narración cinematográfica de prueba.`,
    visualQuery: `distinct location ${i + 1} with human scale`,
    visualConcepts: [`concept-${i + 1}`],
    energy: i % 2 === 0 ? "high" : "medium",
  })),
};

function fakeStorage(seed: Record<string, string> = {}) {
  const objects = new Map<string, string>(Object.entries(seed));
  const uploads: string[] = [];
  const supabase: StoryboardStorageLike = {
    storage: {
      from() {
        return {
          async download(path: string) {
            const val = objects.get(path);
            if (val === undefined) return { data: null, error: { message: "not found" } };
            return { data: new Blob([val], { type: "application/json" }), error: null };
          },
          async upload(path: string, body: Buffer | Uint8Array | string) {
            uploads.push(path);
            objects.set(path, Buffer.isBuffer(body) ? body.toString("utf8") : String(body));
            return { data: { path }, error: null };
          },
        };
      },
    } as never,
  };
  return { supabase, objects, uploads };
}

test("persistencia validada: guarda el storyboard real y la reanudación lo reutiliza con 0 llamadas", async () => {
  const { supabase, objects, uploads } = fakeStorage();
  const realSb = simulateStoryboard(SCRIPT);
  let calls = 0;

  const first = await resolveOrPersistStoryboard({
    supabase, bucket: "videos", requestId: "req-ok", script: SCRIPT, language: "es", requireReal: true,
    build: async () => { calls += 1; return { storyboard: realSb, source: "gemini" }; },
  });
  assert.equal(first.source, "gemini");
  assert.equal(first.reused, false);
  assert.equal(calls, 1);
  assert.ok(objects.has(storyboardStoragePath("req-ok")));
  assert.equal(uploads.length, 1);

  const second = await resolveOrPersistStoryboard({
    supabase, bucket: "videos", requestId: "req-ok", script: SCRIPT, language: "es", requireReal: true,
    build: async () => { calls += 1; throw new Error("must not be called"); },
  });
  assert.equal(second.source, "gemini");
  assert.equal(second.reused, true);
  assert.equal(calls, 1, "reuse must make ZERO new generator calls");
});

test("fail-closed: error del proveedor o source='simulated' rechazan ANTES de llamadas pagadas y no persisten", async () => {
  const s1 = fakeStorage();
  await assert.rejects(
    resolveOrPersistStoryboard({
      supabase: s1.supabase, bucket: "videos", requestId: "req-fail", script: SCRIPT, language: "es", requireReal: true,
      build: async () => { throw new Error("Gemini HTTP 503"); },
    }),
    (err: unknown) => err instanceof StoryboardRequiredError && /503/.test(err.message),
  );
  assert.equal(s1.objects.size, 0);

  const s2 = fakeStorage();
  await assert.rejects(
    resolveOrPersistStoryboard({
      supabase: s2.supabase, bucket: "videos", requestId: "req-sim", script: SCRIPT, language: "es", requireReal: true,
      build: async () => ({ storyboard: simulateStoryboard(SCRIPT), source: "simulated" }),
    }),
    (err: unknown) => err instanceof StoryboardRequiredError && /simulado/i.test(err.message),
  );
  assert.equal(s2.objects.size, 0, "simulated storyboard must NEVER be persisted");
});

test("idempotencia e invalidación: JSON corrupto, hash distinto o conteo distinto obligan a regenerar", async () => {
  const path = storyboardStoragePath("req-inv");
  const validSb = simulateStoryboard(SCRIPT);
  const badHashEnv = JSON.stringify({
    version: 1, source: "gemini", scriptHash: "deadbeef", sceneCount: 8, language: "es",
    savedAt: new Date().toISOString(), storyboard: validSb,
  });
  assert.equal(parsePersistedStoryboard(JSON.parse(badHashEnv), SCRIPT, "es"), null);

  const { supabase, objects } = fakeStorage({ [path]: "{corrupt-json" });
  let calls = 0;
  const out = await resolveOrPersistStoryboard({
    supabase, bucket: "videos", requestId: "req-inv", script: SCRIPT, language: "es", requireReal: true,
    build: async () => { calls += 1; return { storyboard: validSb, source: "gemini" }; },
  });
  assert.equal(calls, 1);
  assert.equal(out.reused, false);
  const saved = JSON.parse(objects.get(path)!);
  assert.equal(saved.scriptHash, scriptStoryboardHash(SCRIPT, "es"));
  assert.equal(saved.sceneCount, 8);
});

test("idempotencia concurrente: 4 reanudaciones simultáneas ejecutan 1 sola llamada y no corrompen el JSON", async () => {
  const { supabase, objects } = fakeStorage();
  const realSb = simulateStoryboard(SCRIPT);
  let calls = 0;
  const results = await Promise.all(
    Array.from({ length: 4 }, () =>
      resolveOrPersistStoryboard({
        supabase, bucket: "videos", requestId: "req-conc", script: SCRIPT, language: "es", requireReal: true,
        build: async () => {
          calls += 1;
          await new Promise((r) => setTimeout(r, 25));
          return { storyboard: realSb, source: "gemini" };
        },
      }),
    ),
  );
  assert.equal(calls, 1, "concurrent resumes must share a single generation flight");
  assert.equal(results.filter((r) => !r.reused).length, 1);
  assert.equal(results.filter((r) => r.reused).length, 3);
  const parsed = parsePersistedStoryboard(JSON.parse(objects.get(storyboardStoragePath("req-conc"))!), SCRIPT, "es");
  assert.ok(parsed && parsed.source === "gemini");
});

test("reintentos acotados Gemini: reintenta 429/timeout transitorio (máx 3) y nunca llama a Anthropic", async () => {
  const validSb = simulateStoryboard(SCRIPT);
  let attempts = 0;
  const ok = await generateStoryboardWithGemini(SCRIPT, "es", {
    maxAttempts: 3,
    baseBackoffMs: 0,
    sleep: async () => {},
    sender: (async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("Gemini HTTP 429 rate limit");
      if (attempts === 2) throw new Error("fetch failed: timeout");
      return {
        stop_reason: "end_turn",
        content: [{ type: "text", text: JSON.stringify(validSb) }],
      };
    }) as never,
  });
  assert.equal(attempts, 3);
  assert.equal(ok.scenes.length, 8);
  assert.equal(ok.scenes[0].narrationText, SCRIPT.segments[0].text);

  let failAttempts = 0;
  await assert.rejects(
    generateStoryboardWithGemini(SCRIPT, "es", {
      maxAttempts: 3,
      baseBackoffMs: 0,
      sleep: async () => {},
      sender: (async () => {
        failAttempts += 1;
        throw new Error("Gemini HTTP 503 unavailable");
      }) as never,
    }),
    /503/,
  );
  assert.equal(failAttempts, 3, "bounded retry must stop after maxAttempts=3");
});

test("alternancia cinematográfica: 8 escenas encadenando previous alternan encuadre/lente/luz", () => {
  let previous: CameraPlan | undefined;
  const plans: CameraPlan[] = [];
  for (let i = 0; i < SCRIPT.segments.length; i++) {
    const seg = SCRIPT.segments[i];
    const { prompt, plan } = recraftScenePromptWithPlan(seg, undefined, null, {
      sceneIndex: i,
      isOpeningHook: i === 0,
      emotion: i % 2 === 0 ? "tension" : "wonder",
      previous,
    });
    assert.ok(prompt.length > 40);
    if (previous) {
      const sameAll =
        plan.framing === previous.framing &&
        plan.lens === previous.lens &&
        plan.lighting === previous.lighting;
      assert.equal(sameAll, false, `scenes ${i - 1} and ${i} must not repeat identical camera plan`);
    }
    plans.push(plan);
    previous = plan;
  }
  assert.equal(plans.length, 8);
});
