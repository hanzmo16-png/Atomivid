import assert from "node:assert/strict";
import test from "node:test";
import { soundCueVolume, validateDirection } from "../../../../remotion/long-form-direction";
import {
  buildDocumentaryVisualBible,
  buildNicheNarrativeGuidance,
  buildNichePhotographyPrompt,
  buildNicheResearchGuidance,
  DOCUMENTARY_NICHES,
  getNicheProfile,
  inferDocumentaryNiche,
  NICHE_PROFILES,
} from "./niche-profiles";
import { buildDocumentarySoundCues, selectNicheMusicStyle } from "./sound-design";
import { sequencesFromScript } from "./script-sequences";
import { directSequenceScenes, sequenceDirectionFindings, sequenceShotsForSpan } from "./sequence-direction";
import { directImpactScenes } from "./impact-direction";
import { resolveSequences, PLAN_ESTIMATE_AVAILABILITY } from "./sequence-intent";
import { computeProductionPlan } from "./production-plan";
import { assertAiVideoBudget, emptyAiVideoLedgerState, getAiVideoCostConfig } from "./ai-video-cost-guard";
import { estimateDocumentaryProfileCost, getLongFormBudget } from "./cost";
import { ScriptJobFieldsSchema } from "./script-job-types";
import { ideaNote } from "@/components/dashboard/simple-create/home";
import { synthesizeBeatNarrationProductionCached } from "./production-tts-cache";
import { wrapDurableVideoProvider } from "./ai-video-durable-provider";
import { SupplyUnavailableError } from "@/lib/supply/policy";
import { memoryLedgerStore } from "@/lib/production-intelligence/ledger";
import type { LedgerStore } from "@/lib/paid-calls/gate";
import type { VideoProvider, VoiceProvider } from "@/lib/providers/types";

test("niche-profiles: all 7 niches define distinct narrative, visual bible, harmony look within validateDirection bounds, and accurate auto-inference", () => {
  const realNiches = DOCUMENTARY_NICHES.filter((n) => n !== "general");
  assert.equal(realNiches.length, 7);

  for (const niche of DOCUMENTARY_NICHES) {
    const p = NICHE_PROFILES[niche];
    assert.ok(p.labelEs.length > 3);
    assert.ok(p.narrative.hookDirective.length > 20);
    assert.ok(p.narrative.actStructureDirective.length > 20);
    assert.ok(p.cinematography.negativeConstraints.length >= 3);
    // Validate harmonyLook passes Remotion's validateDirection bounds on non-archival media!
    assert.doesNotThrow(() =>
      validateDirection(
        [
          {
            id: `s-${niche}`,
            startSeconds: 0,
            endSeconds: 5,
            provenance: "stock_illustrative",
            direction: { camera: "push", eased: true, look: p.cinematography.harmonyLook },
          },
        ],
        undefined,
        5,
      ),
    );
  }

  assert.equal(
    inferDocumentaryNiche("Los grandes misterios del universo que la ciencia todavía no puede explicar"),
    "science_universe",
  );
  assert.equal(inferDocumentaryNiche("La caída de Constantinopla en el siglo XV"), "history");
  assert.equal(inferDocumentaryNiche("El enigma sin resolver del Triángulo de las Bermudas"), "mystery");
  assert.equal(inferDocumentaryNiche("La vida secreta de los océanos profundos y arrecifes de coral"), "nature");
  assert.equal(inferDocumentaryNiche("Cómo funciona la teoría de juegos explicado con ejemplos"), "education");
  assert.equal(inferDocumentaryNiche("Cómo los semiconductores de silicio y la inteligencia artificial cambiaron la ingeniería"), "technology");
  assert.equal(inferDocumentaryNiche("La mente de Nikola Tesla: biografía de un genio olvidado"), "biography");

  const bible = buildDocumentaryVisualBible({
    topic: "Los grandes misterios del universo que la ciencia todavía no puede explicar",
    language: "es",
    durationMinutes: 30,
  });
  assert.equal(bible.niche, "science_universe");
  assert.match(buildNicheResearchGuidance(getNicheProfile("science_universe"), 30), /focused web search/i);
  assert.match(buildNicheNarrativeGuidance(getNicheProfile("science_universe"), 30), /three unmistakable macro-acts/i);

  const photoPrompt = buildNichePhotographyPrompt({
    visualIntent: "Deep space galaxy cluster gravitational lensing distortion",
    bible,
    role: "CONTEXT",
    scale: "WIDE",
    emotionalTone: "wonder",
    place: "Atacama observatory sky",
    isContinuation: true,
  });
  assert.match(photoPrompt, /wide establishing shot/i);
  assert.match(photoPrompt, /visual continuity/i);
  assert.match(photoPrompt, /Strictly no text, captions, subtitles, logos, watermarks/i);
});

test("sound-design: chapter-aware SoundCue scoring validates cleanly in Remotion and stays within 0.28 non-voice bus cap", () => {
  const durationSeconds = 600;
  const beats = [
    { id: "beat-1", startSeconds: 0, endSeconds: 45, type: "hook", emotionalTone: "wonder", tension: "rise" as const },
    { id: "beat-2", startSeconds: 45, endSeconds: 180, type: "context", emotionalTone: "reflective", tension: "reflection" as const },
    { id: "beat-3", startSeconds: 180, endSeconds: 360, type: "twist", emotionalTone: "dramatic", tension: "rise" as const },
    { id: "beat-4", startSeconds: 360, endSeconds: 510, type: "insight", emotionalTone: "reflective", tension: "release" as const },
    { id: "beat-5", startSeconds: 510, endSeconds: 600, type: "payoff", emotionalTone: "wonder", tension: "rise" as const },
  ];

  const cues = buildDocumentarySoundCues({
    musicUrl: "https://storage.local.test/music/cosmic-score.mp3",
    durationSeconds,
    beats,
    topic: "Los grandes misterios del universo que la ciencia todavía no puede explicar",
    niche: "science_universe",
  });

  assert.ok(cues.length >= 3, "multi-chapter 10-min doc should produce distinct energy arcs");
  assert.doesNotThrow(() => validateDirection([], cues, durationSeconds));
  assert.notEqual(cues[0].sourceStartSeconds, cues[1].sourceStartSeconds, "arcs should offset sourceStartSeconds to avoid loop monotony");

  // Even during crossfade overlap AND inside a narration silence gap, total bus stays <= 0.28
  const gaps = [{ startSeconds: 179, endSeconds: 182 }];
  const overlapT = 180;
  const totalVol = cues.reduce((sum, c) => sum + soundCueVolume(c, overlapT, cues, gaps), 0);
  assert.ok(totalVol <= 0.2801, `non-voice bus exceeded 0.28 cap: ${totalVol}`);
  assert.match(selectNicheMusicStyle("Misterios del universo", "science_universe"), /espacio|universo/i);
});

test("V6 cinematography: sequence slugs activate opening statement, WIDE bleed breathes with eased motion, and MEDIUM focus rotation eliminates IDENTICAL_PUSH_RUN", () => {
  const narration =
    "En el año 1929 Edwin Hubble observó galaxias alejándose rápidamente en el cielo profundo desde el observatorio del monte Wilson " +
    "y la expansión acelerada del cosmos reveló la existencia de la energía oscura invisible en el espacio interestelar profundo.";
  const seqs = sequencesFromScript([
    {
      id: "beat-1",
      type: "hook",
      purpose: "Opening cosmic paradox",
      narration,
      visuals: [
        {
          beatClass: "PLACE",
          description: "Mount Wilson observatory telescope under deep starry night sky",
          motion: false,
          place: "Mount Wilson Observatory",
          era: "1929",
          quote: "En el año 1929 Edwin Hubble observó",
          impact: 3,
          impactReason: "Opening hook establishing historical cosmic discovery",
        },
        {
          beatClass: "IDENTITY",
          description: "Astronomer analyzing photographic glass plates in dim room",
          motion: false,
          place: "Mount Wilson",
          era: "1929",
          quote: "galaxias alejándose rápidamente en el cielo profundo",
          identity: { entity: "Edwin Hubble", sourceIds: ["src-1"] },
          impact: 2,
          impactReason: "Key scientific figure",
        },
        {
          beatClass: "IDENTITY",
          description: "Astronomer measuring redshift spectra on desk",
          motion: false,
          place: "Mount Wilson",
          era: "1929",
          quote: "desde el observatorio del monte Wilson y",
          identity: { entity: "Edwin Hubble", sourceIds: ["src-1"] },
          impact: 2,
          impactReason: "Continuation of measurement",
        },
        {
          beatClass: "IDENTITY",
          description: "Close view of astronomer notebook with cosmic calculations",
          motion: false,
          place: "Mount Wilson",
          era: "1929",
          quote: "la expansión acelerada del cosmos reveló la",
          identity: { entity: "Edwin Hubble", sourceIds: ["src-1"] },
          impact: 2,
          impactReason: "Third consecutive medium shot",
        },
      ],
    },
  ]);

  assert.ok(seqs && seqs.length === 1);
  assert.deepEqual(seqs[0].slug, { year: "1929", place: "Mount Wilson Observatory" });

  const resolved = resolveSequences(seqs, PLAN_ESTIMATE_AVAILABILITY);
  const shots = sequenceShotsForSpan({ beatId: "beat-1", startSec: 0, endSec: 28, narration, sequences: resolved });
  const baseScenes = shots.map((sh) => ({
    id: sh.id,
    startSeconds: sh.startSec,
    endSeconds: sh.endSec,
    asset: { kind: "media" as const, mediaType: "image" as const, url: "https://example.test/img.jpg" },
    motion: "static" as const,
    direction: { look: { contrast: 1.07, saturation: 1.03, vignette: 0.22 } },
  }));
  const executions = shots.map(() => ({ assetMeta: { provenance: { kind: "stock_illustrative" as const, provider: "pexels", license: "Pexels" } } }));

  const v5Scenes = directSequenceScenes(baseScenes, shots, executions);
  const v6Scenes = directImpactScenes(v5Scenes, shots, executions);

  // Opening WIDE impact-3 shot promoted to bleed + statement + harmony look preserved (camera stays immutable per impact contract)
  assert.equal(v6Scenes[0].direction?.shot?.wide, "bleed");
  assert.deepEqual(v6Scenes[0].direction?.shot?.statement, { year: "1929", place: "Mount Wilson Observatory" });
  assert.equal(v6Scenes[0].direction?.camera, "still");
  assert.equal(v6Scenes[0].direction?.look?.vignette, 0.22);

  // 3 consecutive MEDIUM shots must have rotated rule-of-thirds focus points -> ZERO IDENTICAL_PUSH_RUN!
  const findings = sequenceDirectionFindings(v6Scenes, shots);
  assert.equal(
    findings.filter((f) => f.code === "IDENTICAL_PUSH_RUN").length,
    0,
    "rotating rule-of-thirds MEDIUM focuses must prevent IDENTICAL_PUSH_RUN",
  );
  assert.doesNotThrow(() => validateDirection(v6Scenes, undefined, 28));
});

test("financial discipline: Recraft + Cinematic respects maxImageUsd ceiling, assertAiVideoBudget honors explicit flag, and cost matrix computes 5/10/20/30 min", () => {
  const longBeats = Array.from({ length: 12 }, (_, i) => ({
    id: `beat-${i + 1}`,
    type: i === 0 ? ("hook" as const) : ("setup" as const),
    narration: Array.from({ length: 140 }, () => "universo").join(" "),
  }));

  const plan = computeProductionPlan({
    topic: "Los grandes misterios del universo",
    beats: longBeats,
    strategy: "cinematic",
    providers: { voice: "elevenlabs", footage: "pexels", image: "recraft", aiVideo: "veo", music: "curated-library" },
    aiVideoEnabled: false,
    version: 3,
  });
  const maxImageUsd = getLongFormBudget().maxImageUsd;
  assert.ok(plan.estimatedImageCostUsd !== undefined && plan.allocation !== undefined);
  assert.ok(
    plan.estimatedImageCostUsd <= maxImageUsd + 1e-6,
    `Recraft + Cinematic image cost ($${plan.estimatedImageCostUsd}) must never exceed maxImageUsd ($${maxImageUsd})`,
  );
  assert.ok(
    plan.allocation.maxAiImageGenerations * (plan.imagePriority?.perImageUsd ?? 0.04) <= maxImageUsd + 1e-6,
    "planned + regeneration reserve must fit within maxImageUsd",
  );

  // Explicit aiVideoEnabled override works regardless of process.env
  const cfg = getAiVideoCostConfig("balanced");
  const denied = assertAiVideoBudget(emptyAiVideoLedgerState(), 8, 0.96, 600, cfg, { aiVideoEnabled: false });
  assert.equal(denied.allowed, false);
  const allowed = assertAiVideoBudget(emptyAiVideoLedgerState(), 8, 0.96, 600, cfg, { aiVideoEnabled: true });
  assert.equal(allowed.allowed, true);

  // Cost matrix across 5, 10, 20, 30 min
  for (const dur of [5, 10, 20, 30]) {
    const eco = estimateDocumentaryProfileCost({ durationMinutes: dur, profile: "economical" });
    const bal = estimateDocumentaryProfileCost({ durationMinutes: dur, profile: "balanced" });
    const cin = estimateDocumentaryProfileCost({ durationMinutes: dur, profile: "cinematic", aiVideoEnabled: true });
    assert.ok(eco.estimatedProviderCashUsd < bal.estimatedProviderCashUsd);
    assert.ok(bal.estimatedProviderCashUsd < cin.estimatedProviderCashUsd);
    assert.ok(cin.providerUsdPerMinute > 0);
  }
});

test("UX & schema contracts: optional niche validates in ScriptJobFieldsSchema and YouTube >200-char ideaNote warns explicitly", () => {
  const withNiche = ScriptJobFieldsSchema.parse({
    topic: "Los grandes misterios del universo",
    durationMinutes: "30",
    sources: "",
    openQuestions: "",
    language: "es",
    niche: "science_universe",
  });
  assert.equal(withNiche.niche, "science_universe");

  const legacyWithoutNiche = ScriptJobFieldsSchema.parse({
    topic: "Los grandes misterios del universo",
    durationMinutes: "10",
    sources: "",
    openQuestions: "",
    language: "es",
  });
  assert.equal(legacyWithoutNiche.niche, undefined);

  assert.equal(ideaNote("youtube", "Idea corta"), null);
  assert.match(ideaNote("youtube", "x".repeat(220)) ?? "", /200 caracteres/i);
});

function makeInMemoryStorageSupabase() {
  const files = new Map<string, Buffer>();
  const supabase = {
    storage: {
      from() {
        return {
          async download(path: string) {
            const buf = files.get(path);
            if (!buf) return { data: null, error: { message: "not found" } };
            return {
              data: {
                async text() {
                  return buf.toString("utf8");
                },
                async arrayBuffer() {
                  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
                },
              },
              error: null,
            };
          },
          async upload(path: string, body: Buffer) {
            files.set(path, Buffer.from(body));
            return { error: null };
          },
        };
      },
    },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any;
  return { supabase, files };
}

function makeRefusingThenHealthyLedger(provider: string): LedgerStore {
  const real = memoryLedgerStore();
  let refusedOnce = false;
  return {
    get: (key) => real.get(key),
    insert: async (op) => {
      if (!refusedOnce) {
        refusedOnce = true;
        throw new SupplyUnavailableError(provider, "concurrency cap reached");
      }
      return real.insert(op);
    },
    update: (key, expected, patch) => real.update(key, expected, patch),
  };
}

test("recovery: refused TTS supply gate leaves zero STARTED Storage records and retry succeeds without stranding", async () => {
  const { supabase, files } = makeInMemoryStorageSupabase();
  const ledger = makeRefusingThenHealthyLedger("elevenlabs");
  let synthCalls = 0;
  const voiceProvider: VoiceProvider = {
    name: "elevenlabs",
    async synthesize(text) {
      synthCalls++;
      return {
        audioBuffer: Buffer.from(`tts-audio-${text}`),
        mimeType: "audio/mpeg",
        extension: "mp3",
        durationSeconds: 3.2,
        words: text.split(/\s+/).filter(Boolean).map((w, i) => ({ text: w, startSeconds: i * 0.4, endSeconds: i * 0.4 + 0.3 })),
      };
    },
  };
  const ctx = {
    videoId: "doc-recovery-tts-1",
    bucket: "videos",
    voiceIdentity: { voiceId: "v-1", modelId: "eleven_multilingual_v2", voiceSettingsJson: JSON.stringify({ stability: 0.45 }) },
    ledger,
  };
  const beat = { id: "beat-1", narration: "La energía oscura acelera la expansión cósmica." };

  await assert.rejects(
    () => synthesizeBeatNarrationProductionCached(supabase, voiceProvider, beat, "es", ctx),
    SupplyUnavailableError,
  );
  assert.equal(synthCalls, 0, "provider must never be called when supply gate refuses");
  assert.equal(files.size, 0, "refused supply gate must leave ZERO STARTED records in Storage");

  const recovered = await synthesizeBeatNarrationProductionCached(supabase, voiceProvider, beat, "es", ctx);
  assert.equal(synthCalls, 1);
  assert.equal(recovered.reused, false);
  assert.ok(recovered.audioBuffer.byteLength > 0);
});

test("recovery: refused Runway supply gate leaves zero STARTED Storage records and retry succeeds without stranding", async () => {
  const { supabase, files } = makeInMemoryStorageSupabase();
  const ledger = makeRefusingThenHealthyLedger("runway");
  let videoCalls = 0;
  const innerRunway: VideoProvider = {
    name: "runway",
    capabilities: {
      id: "runway",
      models: ["gen4_turbo"],
      formats: ["mp4"],
      aspectRatios: ["16:9"],
      timeoutMs: 120_000,
      maxRetries: 0,
    },
    isAvailable: () => true,
    async generateVideo(req) {
      videoCalls++;
      return {
        buffer: Buffer.from("fake-mp4-bytes"),
        mimeType: "video/mp4",
        extension: "mp4",
        width: 1280,
        height: 720,
        durationSeconds: req.durationSeconds,
        model: "gen4_turbo",
        costUsd: 0.5,
        providerJobId: "rw-job-1",
      };
    },
  };
  const wrapped = wrapDurableVideoProvider(innerRunway, {
    supabase,
    scopeId: "doc-recovery-runway-1",
    ledger,
  });
  const req = {
    prompt: "Deep nebula clouds swirling slowly in space",
    aspectRatio: "16:9" as const,
    durationSeconds: 10,
    maxCostUsd: 0.5,
    metadata: { shotId: "shot-01" },
  };

  await assert.rejects(() => wrapped.generateVideo(req), SupplyUnavailableError);
  assert.equal(videoCalls, 0, "Runway must never be called when supply gate refuses");
  assert.equal(files.size, 0, "refused supply gate must leave ZERO STARTED records in Storage for Runway");

  const asset = await wrapped.generateVideo(req);
  assert.equal(videoCalls, 1);
  assert.equal(asset.providerJobId, "rw-job-1");
});

test("certification guards: scoped USD 26 budget applies ONLY to its UUID, ElevenLabs default reconciles to 0.20, and Long Form never consumes ordinary Reel quotas", async () => {
  const targetId = "11111111-2222-4333-8444-555555555555";
  const otherId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const env = { LONG_FORM_REQUEST_MAX_TOTAL_USD: `${targetId}:26` };

  assert.equal(getLongFormBudget(env, targetId).maxTotalUsd, 26);
  assert.equal(getLongFormBudget(env, otherId).maxTotalUsd, 20, "other requests must keep global USD 20 ceiling");
  assert.equal(getLongFormBudget(env).maxTotalUsd, 20, "unscoped calls must keep global USD 20 ceiling");
  assert.equal(getLongFormBudget({ LONG_FORM_REQUEST_MAX_TOTAL_USD: `${targetId}:99` }, targetId).maxTotalUsd, 20, "values above hard safety cap (30) must be ignored");

  const { getPricingConfig } = await import("@/lib/billing/pricing");
  const prevRate = process.env.PRICING_ELEVENLABS_USD_PER_1K_CHARS;
  process.env.PRICING_ELEVENLABS_USD_PER_1K_CHARS = "0.2";
  try {
    assert.equal(getPricingConfig().elevenLabsUsdPer1kChars, 0.2, "reconciled ElevenLabs env rate must match render.yml (0.20)");
  } finally {
    if (prevRate === undefined) delete process.env.PRICING_ELEVENLABS_USD_PER_1K_CHARS;
    else process.env.PRICING_ELEVENLABS_USD_PER_1K_CHARS = prevRate;
  }

  const { assertCanGenerate } = await import("@/lib/billing/quota");
  const neqFilters: Array<[string, string]> = [];
  const fakeSvc = {
    from(table: string) {
      const builder = {
        select: () => builder,
        eq: () => builder,
        neq: (col: string, val: string) => {
          neqFilters.push([col, val]);
          return builder;
        },
        in: () => builder,
        or: () => builder,
        maybeSingle: async () => ({ data: { status: "active", price_id: null }, error: null }),
        then: (resolve: (v: unknown) => unknown) => resolve({ data: null, count: 1, error: null }),
      };
      if (table === "subscriptions" || table === "video_requests") return builder;
      throw new Error(`unexpected table ${table}`);
    },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any;

  const retailLongForm = await assertCanGenerate(fakeSvc, "retail-user-1", "long_form", { id: "retail-user-1", email_confirmed_at: "2026-10-01" });
  assert.equal(retailLongForm.allowed, false, "non-owner retail subscription must not spend ordinary Reel quota on Long Form");
  assert.match(retailLongForm.allowed ? "" : retailLongForm.reason, /no consumen cuotas ordinarias de Reels/i);

  const retailReel = await assertCanGenerate(fakeSvc, "retail-user-1", "visual", { id: "retail-user-1", email_confirmed_at: "2026-10-01" });
  assert.equal(retailReel.allowed, true);
  assert.ok(
    neqFilters.some(([c, v]) => c === "mode" && v === "long_form"),
    "normal Reel quota count must exclude mode=long_form rows",
  );

  // Regression: 30-min niche research params MUST pass anthropicReservation (max_uses === 1)
  const { researchDocumentary } = await import("./research");
  const { anthropicReservation } = await import("@/lib/supply/anthropic-cost");
  let capturedParams: Record<string, unknown> | null = null;
  await researchDocumentary(
    {
      topic: "Los grandes misterios del universo",
      references: [],
      openQuestions: [],
      niche: "science_universe",
      durationMinutes: 30,
    },
    async (params) => {
      capturedParams = params as unknown as Record<string, unknown>;
      const urls = ["https://science.nasa.gov/universe", "https://www.esa.int/Science_Exploration/Space_Science/Planck"];
      return {
        stop_reason: "end_turn",
        content: [
          {
            type: "web_search_tool_result",
            tool_use_id: "search-1",
            content: urls.map((url) => ({ type: "web_search_result", url, title: "Source", encrypted_content: "opaque", page_age: null })),
          },
          {
            type: "text",
            text: "La energía oscura representa cerca del 68% del universo observable según Planck y JWST.",
            citations: urls.map((url, i) => ({
              type: "web_search_result_location",
              url,
              title: i === 0 ? "NASA Science" : "ESA Planck",
              encrypted_index: "opaque",
              cited_text: i === 0
                ? "Dark energy makes up roughly 68 percent of the observable universe."
                : "Planck precision cosmology measurements constrain cosmic expansion parameters.",
            })),
          },
        ] as never,
      };
    },
  );
  assert.ok(capturedParams !== null);
  const reserved = anthropicReservation(capturedParams as { model: string; max_tokens: number }, {
    scriptInputUsdPer1MTokens: 2,
    scriptOutputUsdPer1MTokens: 10,
  });
  assert.ok(reserved > 0, "30-min niche research must pass anthropicReservation cleanly");

  // Regression (real run 22270bfa block 4): half-quoted key `alternates":` right after `"era":""`
  const { extractJsonDocument } = await import("./response-normalizer");
  const halfQuoted = '{"visuals":[{"place":"","era":"",alternates":["redshifted light","wavelength expansion"],"beatClass":"PROCESS"}]}';
  const parsed = extractJsonDocument(halfQuoted) as { visuals: Array<{ era: string; alternates: string[]; beatClass: string }> };
  assert.equal(parsed.visuals[0].era, "");
  assert.deepEqual(parsed.visuals[0].alternates, ["redshifted light", "wavelength expansion"]);
  assert.equal(parsed.visuals[0].beatClass, "PROCESS");
});


