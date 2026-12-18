import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import ffmpeg from "@ffmpeg-installer/ffmpeg";
import { impactMotion } from "../../../remotion/impact-motion";
import { hookStatus, plannedHookStatus } from "./long-form/impact-direction";
import { cinematicV6Enabled } from "./long-form/cinematic-v6-access";
import { sequencesFromScript } from "./long-form/script-sequences";
import { PLAN_ESTIMATE_AVAILABILITY, resolveSequences, validateImpactIntents, validateSequenceIntents } from "./long-form/sequence-intent";
import { planSequenceShots } from "./long-form/sequence-direction";
import { planReceipt, newPlanBlock, planLabel } from "./long-form/plan-assurance";
import type { ProductionPlan } from "./long-form/production-plan-types";
import { DeliverableUnverifiedError } from "./deliverable-check";
import { assertDeliveryMix, checkFinalAudio, masterForDelivery, verifyReelMaster } from "./delivery-quality";

const plan = { version: 6, strategy: "balanced", sequences: [{ id: "a" }], providers: { image: "flux" }, estimatedProviderCostUsd: 1 } as unknown as ProductionPlan;
const standard = { ...plan, version: 3, sequences: undefined };

test("V6 without access or sequences cannot be confirmed; standard remains explicit", () => {
  assert.ok(newPlanBlock(plan, false));
  assert.ok(newPlanBlock(standard, true));
  assert.ok(newPlanBlock({ ...plan, sequences: [] }, true));
  assert.equal(newPlanBlock(plan, true), null);
  assert.equal(newPlanBlock(standard, false), null);
  assert.match(planLabel(standard), /Estándar V3/);
  assert.match(planLabel(plan), /Cinematic V6/);
});

test("changing engine, provider, strategy or price invalidates the displayed receipt", () => {
  for (const next of [standard, { ...plan, providers: { ...plan.providers, image: "recraft" } },
    { ...plan, strategy: "cinematic" as const }, { ...plan, estimatedProviderCostUsd: 1.1 }])
    assert.notEqual(planReceipt(plan), planReceipt(next));
  assert.equal(planReceipt(plan), planReceipt(JSON.parse(JSON.stringify(plan))));
});

test("actual V6 route: verified account, script, sequence, shot allocation and opening", () => {
  const owner = {email:"test@example.invalid", email_confirmed_at:"2026-01-01"};
  assert.equal(cinematicV6Enabled(owner, {}), false);
  assert.equal(cinematicV6Enabled(owner, {CINEMATIC_V6_ENABLED_EMAILS:owner.email}), true);
  const visuals = [
    {beatClass:"PLACE", quote:"El río ya no llega al mar", description:"aerial view of the dry river delta", impact:3, impactReason:"La pregunta nace del cauce vacío."},
    {beatClass:"PROCESS", quote:"La arena dibuja el cauce antiguo", description:"sand tracing the river bed", impact:1, impactReason:"Dejar observar la huella."},
  ];
  const beats = [{id:"opening",type:"hook" as const,narration:"El río ya no llega al mar. La arena dibuja el cauce antiguo.",visuals}];
  const intent = sequencesFromScript(beats, {maxShotSec:8});
  assert.ok(intent);
  assert.deepEqual(validateSequenceIntents(intent, beats).errors, []);
  assert.deepEqual(validateImpactIntents(intent), []);
  const resolved = resolveSequences(intent, PLAN_ESTIMATE_AVAILABILITY);
  const {shots} = planSequenceShots(beats, resolved);
  assert.equal(shots.length, 2);
  assert.deepEqual(shots.map(s => s.sequenceSlot?.impact), [3,1]);
  assert.equal(plannedHookStatus(resolved, shots).status, "HOOK_FILLED");
  assert.equal(sequencesFromScript([{...beats[0],visuals:[visuals[0],{...visuals[1],impact:undefined}]}]), null);
});

test("an unresolved opening is not evidence; an opening at 15s is late", () => {
  assert.equal(plannedHookStatus([], [{ id: "s", startSec: 0, sequenceSlot: { impact: 3, sequenceId: "missing", index: 0 } } as never]).status, "HOOK_UNFILLED");
  const shot = { id: "s", startSeconds: 0, direction: { shot: { impact: 3 } } };
  assert.equal(hookStatus([{ ...shot, asset: { kind: "graphic", graphic: { kind: "card" } } } as never]).status, "HOOK_UNFILLED");
  assert.equal(hookStatus([{ ...shot, asset: { kind: "media" } } as never]).status, "HOOK_FILLED");
  assert.equal(hookStatus([{ ...shot, startSeconds: 15, asset: { kind: "media" } } as never]).status, "NO_HOOK_DECLARED");
});

test("V6 rests, respects footage, lands before cut; legacy motion unchanged", () => {
  assert.equal(impactMotion(1, 0.6, 7, false).medium, 0);
  assert.equal(impactMotion(3, 0.6, 7, true).wide, 1);
  assert.equal(impactMotion(undefined, 0.6, 7, false).medium, 0.6);
  assert.equal(impactMotion(3, 1, 1, false).wide, 1);
  const frames = Array.from({length: 101}, (_, i) => impactMotion(3, i / 100, 7, false).wide);
  assert.ok(frames.every((x, i) => x <= 1.035 && (!i || x >= frames[i - 1])));
  assert.ok(frames[50] > 1);
  assert.equal(frames[82], frames[100]);
});

test("non-finite or noncompliant loudness and peaks fail closed", () => {
  for (const [integratedLufs, truePeakDbtp] of [[NaN,-2],[-16,Infinity],[-16,-1.49],[-18,-2],[-14,-2]])
    assert.throws(() => assertDeliveryMix({ integratedLufs, truePeakDbtp }), DeliverableUnverifiedError);
  assertDeliveryMix({integratedLufs:-16, truePeakDbtp:-1.5});
});

const run = promisify(execFile);
test("offline MP4: guarded master, format, timing, truncation, silence and black frames", { timeout: 120000 }, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "delivery-test-"));
  const prev = process.env.FFMPEG_BIN;
  process.env.FFMPEG_BIN = ffmpeg.path;
  try {
    const clip = async (name: string, video: string, audio = "sine=frequency=650:sample_rate=48000:duration=2.5") => {
      const dest = path.join(dir, name + ".mp4");
      await run(ffmpeg.path, ["-nostdin", "-v", "error", "-f", "lavfi", "-i", video,
        ...(audio ? ["-f", "lavfi", "-i", audio, "-c:a", "aac"] : ["-an"]),
        "-c:v", "libx264", "-t", "2.5", "-threads", "2", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-movflags", "+faststart", dest], { timeout: 30000 });
      return dest;
    };
    const video = "color=c=blue:s=1080x1920:r=30:d=2.5";
    const raw = await clip("input", video);
    const good = await masterForDelivery(raw);
    await t.test("normalized output decodes completely", async () => {
      await verifyReelMaster(good, 2.5);
      const bytes = await fs.readFile(good);
      assert.ok(bytes.indexOf("moov") > 0 && bytes.indexOf("moov") < bytes.indexOf("mdat"));
      await checkFinalAudio(good);
      await assert.rejects(checkFinalAudio(raw), /loudness/);
    });
    await t.test("duration mismatch", () => assert.rejects(verifyReelMaster(good, 4), /timing/));
    await t.test("minimum narration duration remains enforced", () => assert.rejects(verifyReelMaster(good, 2.5, 3), DeliverableUnverifiedError));
    await t.test("no audio", async () => {
      const mute = await clip("no-audio", video, "");
      await assert.rejects(verifyReelMaster(mute, 2.5), /AAC/);
      await assert.rejects(masterForDelivery(mute), DeliverableUnverifiedError);
    });
    await t.test("silent track", async () => {
      const silent = await clip("silent", video, "anullsrc=r=48000:cl=stereo");
      await assert.rejects(masterForDelivery(silent), DeliverableUnverifiedError);
    });
    await t.test("black interval", async () => assert.rejects(verifyReelMaster(await clip("black", video.replace("blue", "black")), 2.5), /black/));
    await t.test("wrong frame rate", async () => assert.rejects(verifyReelMaster(await clip("fps", video.replace("30", "24")), 2.5), /fps/));
    await t.test("wrong geometry", async () => assert.rejects(verifyReelMaster(await clip("size", video.replace("1080x1920", "320x240")), 2.5), /1080x1920/));
    await t.test("truncated faststart MP4", async () => {
      const partial = path.join(dir, "partial.mp4");
      await fs.copyFile(good, partial);
      await fs.truncate(partial, Math.floor((await fs.stat(partial)).size * 0.66));
      await assert.rejects(verifyReelMaster(partial, 2.5), DeliverableUnverifiedError);
      await fs.access(raw);
    });
  } finally {
    if (prev === undefined) delete process.env.FFMPEG_BIN;
    else process.env.FFMPEG_BIN = prev;
    await fs.rm(dir, { recursive: true, force: true });
  }
});
