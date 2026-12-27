import assert from "node:assert/strict";
import test from "node:test";
import { evaluateCommercialCertification, type CommercialCertificationInput } from "./commercial-certifier";

function allPassInput(): CommercialCertificationInput {
  const sha = "abc123def456";
  return {
    commitSha: "57ddf74",
    artifactFileName: "estamos-solos-fase13-perfil-d.mp4",
    artifactSha256: sha,
    mixProfileId: "equilibrado",
    audioEvidenceSha256: sha,
    visualEvidenceSha256: sha,
    render: { renderMinutes: 9.02, maxRenderMinutes: 15, outputBytes: 857_718_370, maxBytes: 900 * 1024 * 1024, width: 1920, height: 1080 },
    mixed: { ok: true, containerOk: true, videoOk: true, audioOk: true, avSyncOk: true, decodeOk: true, lastFrameOk: true, segmentCount: 3 },
    visual: { blackIntervals010: 0, blackIntervals005: 0, freezeIntervals: 0 },
    audio: {
      voiceOverMusicSeparationDb: 18.6,
      masterIntegratedLufs: -15.5,
      masterTruePeakDbtp: -1.9,
      gapMeanDb: -35.8,
      audible: true,
      pumpingRisk: "low",
      fatigueRisk: "low",
      clippingDetected: false,
    },
    produceE2E: {
      executed: true,
      freshFirstRun: true,
      reconciled: false,
      hybridRendered: true,
      ambienceActive: true,
      subtitlesAttached: true,
      creativeGateEvaluated: true,
      persisted: true,
    },
    recovery: {
      executed: true,
      reconciledOnRetry: true,
      spentUsdOnRetry: 0,
      noRerender: true,
      integrityPreserved: true,
    },
    delivery: {
      uploadedToIsolatedStorage: true,
      privateOwnerAccessReady: true,
      subtitlesAvailable: true,
      youtubePackageReady: true,
    },
  };
}

test("Fase 13 certifier: solo declara COMMERCIAL_READY cuando TODOS los gates pasan sobre el mismo SHA", () => {
  const res = evaluateCommercialCertification(allPassInput());
  assert.equal(res.COMMERCIAL_READY, true);
  assert.equal(res.status, "COMMERCIAL_READY");
  assert.deepEqual(res.blockingGates, []);
});

test("Fase 13 certifier: audible=false bloquea AUDIO_QC_PASS y COMMERCIAL_READY (evita falso positivo de Fase 12)", () => {
  const bad = allPassInput();
  bad.audio!.audible = false;
  bad.audio!.gapMeanDb = -36.7;
  const res = evaluateCommercialCertification(bad);
  assert.equal(res.gates.AUDIO_QC_PASS.status, "FAIL");
  assert.equal(res.COMMERCIAL_READY, false);
  assert.ok(res.blockingGates.includes("AUDIO_QC_PASS"));
});

test("Fase 13 certifier: rechaza mezclar evidencia de audio de otro MP4 (SHA distinto)", () => {
  const mismatch = allPassInput();
  mismatch.audioEvidenceSha256 = "otro-mp4-sha";
  const res = evaluateCommercialCertification(mismatch);
  assert.equal(res.gates.AUDIO_QC_PASS.status, "FAIL");
  assert.equal(res.COMMERCIAL_READY, false);
});

test("Fase 13 certifier: controles ausentes se clasifican NOT_VERIFIED / BLOCKED, nunca PASS", () => {
  const missing = allPassInput();
  missing.produceE2E = null;
  missing.delivery = {
    uploadedToIsolatedStorage: true,
    privateOwnerAccessReady: false,
    subtitlesAvailable: true,
    youtubePackageReady: true,
    blockedReason: "Pendiente verificación móvil del propietario.",
  };
  const res = evaluateCommercialCertification(missing);
  assert.equal(res.gates.PRODUCE_E2E_PASS.status, "NOT_VERIFIED");
  assert.equal(res.gates.DELIVERY_PASS.status, "BLOCKED");
  assert.equal(res.COMMERCIAL_READY, false);
});
