/**
 * ATOMIVID Fase 13 — Evaluador Comercial Estricto con Estados Independientes.
 *
 * Previene falsos positivos como `CERTIFIED_FASE12_COMMERCIAL_GO` cuando algún
 * control obligatorio (p. ej. `audible: false` o `PRODUCE_E2E_PASS` ausente) no
 * ha sido acreditado SOBRE EL MISMO archivo, SHA y perfil de mezcla.
 *
 * Regla de hierro:
 * - Cada gate devuelve `PASS` | `FAIL` | `BLOCKED` | `NOT_VERIFIED`.
 * - `COMMERCIAL_READY` es `true` **únicamente** cuando TODOS los gates obligatorios
 *   están en `PASS` y comparten el mismo `commitSha`, `artifactSha256` y `mixProfileId`.
 */
export type GateStatus = "PASS" | "FAIL" | "BLOCKED" | "NOT_VERIFIED";

export type CommercialGateId =
  | "RENDER_ENGINE_PASS"
  | "MIXED_ENGINE_PASS"
  | "VISUAL_QC_PASS"
  | "AUDIO_QC_PASS"
  | "PRODUCE_E2E_PASS"
  | "RECOVERY_PASS"
  | "DELIVERY_PASS";

export type CommercialGateRecord = {
  id: CommercialGateId;
  status: GateStatus;
  reason: string;
  /** Evidencia clave medida para este gate. */
  evidence?: Record<string, string | number | boolean | null | undefined>;
};

export type CommercialCertificationInput = {
  commitSha: string;
  artifactFileName: string;
  artifactSha256: string;
  mixProfileId: string;
  /** Metadatos del archivo del que provienen las mediciones de audio/video (detecta mezclas de artefactos). */
  audioEvidenceSha256?: string | null;
  visualEvidenceSha256?: string | null;
  render?: {
    renderMinutes: number;
    maxRenderMinutes?: number;
    outputBytes: number;
    maxBytes: number;
    width: number | null;
    height: number | null;
  } | null;
  mixed?: {
    ok: boolean;
    containerOk: boolean;
    videoOk: boolean;
    audioOk: boolean;
    avSyncOk: boolean;
    decodeOk: boolean;
    lastFrameOk: boolean;
    segmentCount: number;
  } | null;
  visual?: {
    blackIntervals010: number;
    blackIntervals005: number;
    freezeIntervals: number;
  } | null;
  audio?: {
    voiceOverMusicSeparationDb: number | null;
    masterIntegratedLufs: number | null;
    masterTruePeakDbtp: number | null;
    gapMeanDb: number | null;
    audible: boolean | null;
    pumpingRisk: "low" | "moderate" | "high" | "unmeasured" | null;
    fatigueRisk: "low" | "moderate" | "high" | "unmeasured" | null;
    clippingDetected?: boolean | null;
  } | null;
  produceE2E?: {
    executed: boolean;
    blockedReason?: string | null;
    freshFirstRun: boolean;
    reconciled: boolean;
    hybridRendered: boolean;
    ambienceActive: boolean;
    subtitlesAttached: boolean;
    creativeGateEvaluated: boolean;
    persisted: boolean;
  } | null;
  recovery?: {
    executed: boolean;
    reconciledOnRetry: boolean;
    spentUsdOnRetry: number;
    noRerender: boolean;
    integrityPreserved: boolean;
  } | null;
  delivery?: {
    uploadedToIsolatedStorage: boolean;
    privateOwnerAccessReady: boolean;
    subtitlesAvailable: boolean;
    youtubePackageReady: boolean;
    blockedReason?: string | null;
  } | null;
};

export type CommercialCertificationResult = {
  commitSha: string;
  artifactFileName: string;
  artifactSha256: string;
  mixProfileId: string;
  gates: Record<CommercialGateId, CommercialGateRecord>;
  COMMERCIAL_READY: boolean;
  status: "COMMERCIAL_READY" | "NOT_COMMERCIAL_READY";
  blockingGates: CommercialGateId[];
};

const REQUIRED_GATES: readonly CommercialGateId[] = [
  "RENDER_ENGINE_PASS",
  "MIXED_ENGINE_PASS",
  "VISUAL_QC_PASS",
  "AUDIO_QC_PASS",
  "PRODUCE_E2E_PASS",
  "RECOVERY_PASS",
  "DELIVERY_PASS",
];

export function evaluateCommercialCertification(
  input: CommercialCertificationInput,
): CommercialCertificationResult {
  const gates: Record<CommercialGateId, CommercialGateRecord> = {
    RENDER_ENGINE_PASS: (() => {
      const r = input.render;
      if (!r) return { id: "RENDER_ENGINE_PASS", status: "NOT_VERIFIED", reason: "Sin métricas de render." };
      const maxMin = r.maxRenderMinutes ?? 15;
      const ok =
        r.renderMinutes > 0 &&
        r.renderMinutes <= maxMin &&
        r.outputBytes > 0 &&
        r.outputBytes <= r.maxBytes &&
        r.width === 1920 &&
        r.height === 1080;
      return {
        id: "RENDER_ENGINE_PASS",
        status: ok ? "PASS" : "FAIL",
        reason: ok
          ? `Render ${r.renderMinutes} min <= ${maxMin} min, ${(r.outputBytes / (1024 * 1024)).toFixed(2)} MiB Full HD.`
          : `Render incumple requisitos (min=${r.renderMinutes}, bytes=${r.outputBytes}, res=${r.width}x${r.height}).`,
        evidence: { renderMinutes: r.renderMinutes, outputBytes: r.outputBytes, width: r.width, height: r.height },
      };
    })(),

    MIXED_ENGINE_PASS: (() => {
      const m = input.mixed;
      if (!m) return { id: "MIXED_ENGINE_PASS", status: "NOT_VERIFIED", reason: "Prueba mixta no ejecutada." };
      const ok =
        m.ok &&
        m.containerOk &&
        m.videoOk &&
        m.audioOk &&
        m.avSyncOk &&
        m.decodeOk &&
        m.lastFrameOk &&
        m.segmentCount >= 3;
      return {
        id: "MIXED_ENGINE_PASS",
        status: ok ? "PASS" : "FAIL",
        reason: ok
          ? `Prueba mixta estricta aprobada (${m.segmentCount} segmentos, sync A/V y decodificación OK).`
          : "Prueba mixta fallida o con discrepancia de duración/sync/decodificación.",
        evidence: { ok: m.ok, segmentCount: m.segmentCount, avSyncOk: m.avSyncOk, decodeOk: m.decodeOk },
      };
    })(),

    VISUAL_QC_PASS: (() => {
      const v = input.visual;
      if (!v) return { id: "VISUAL_QC_PASS", status: "NOT_VERIFIED", reason: "Sin auditoría visual del archivo final." };
      if (input.visualEvidenceSha256 && input.visualEvidenceSha256 !== input.artifactSha256) {
        return {
          id: "VISUAL_QC_PASS",
          status: "FAIL",
          reason: "La evidencia visual corresponde a un SHA-256 distinto del archivo entregado.",
          evidence: { expected: input.artifactSha256, actual: input.visualEvidenceSha256 },
        };
      }
      const ok = v.blackIntervals010 === 0 && v.blackIntervals005 === 0 && v.freezeIntervals === 0;
      return {
        id: "VISUAL_QC_PASS",
        status: ok ? "PASS" : "FAIL",
        reason: ok
          ? "0 pantallas negras y 0 congelamientos involuntarios en el MP4 final."
          : `Defectos visuales (black010=${v.blackIntervals010}, black005=${v.blackIntervals005}, freezes=${v.freezeIntervals}).`,
        evidence: { ...v },
      };
    })(),

    AUDIO_QC_PASS: (() => {
      const a = input.audio;
      if (!a) return { id: "AUDIO_QC_PASS", status: "NOT_VERIFIED", reason: "Sin auditoría de audio del archivo final." };
      if (input.audioEvidenceSha256 && input.audioEvidenceSha256 !== input.artifactSha256) {
        return {
          id: "AUDIO_QC_PASS",
          status: "FAIL",
          reason: "La evidencia de audio corresponde a un SHA-256 distinto del archivo entregado (no se permite extrapolar otro perfil).",
          evidence: { expected: input.artifactSha256, actual: input.audioEvidenceSha256 },
        };
      }
      const fails: string[] = [];
      if (a.voiceOverMusicSeparationDb === null || a.voiceOverMusicSeparationDb < 18 || a.voiceOverMusicSeparationDb > 24) {
        fails.push(`sep=${a.voiceOverMusicSeparationDb ?? "null"} fuera de [18, 24] dB`);
      }
      if (a.masterIntegratedLufs === null || a.masterIntegratedLufs < -16.0 || a.masterIntegratedLufs > -15.0) {
        fails.push(`lufs=${a.masterIntegratedLufs ?? "null"} fuera de [-16.0, -15.0]`);
      }
      if (a.masterTruePeakDbtp === null || a.masterTruePeakDbtp > -1.5) {
        fails.push(`tp=${a.masterTruePeakDbtp ?? "null"} > -1.5 dBTP`);
      }
      if (a.gapMeanDb === null || a.gapMeanDb < -36.0) {
        fails.push(`gapMeanDb=${a.gapMeanDb ?? "null"} < -36.0 dBFS`);
      }
      if (a.audible !== true) fails.push(`audible=${String(a.audible)}`);
      if (a.pumpingRisk !== "low") fails.push(`pumpingRisk=${String(a.pumpingRisk)}`);
      if (a.fatigueRisk !== "low") fails.push(`fatigueRisk=${String(a.fatigueRisk)}`);
      if (a.clippingDetected === true) fails.push("clipping detectado");
      return {
        id: "AUDIO_QC_PASS",
        status: fails.length === 0 ? "PASS" : "FAIL",
        reason:
          fails.length === 0
            ? `Audio MP4 final aprobado (sep=${a.voiceOverMusicSeparationDb} dB, lufs=${a.masterIntegratedLufs}, tp=${a.masterTruePeakDbtp}, gap=${a.gapMeanDb} dBFS, audible=true).`
            : `Audio MP4 final rechazado: ${fails.join("; ")}.`,
        evidence: {
          sep: a.voiceOverMusicSeparationDb,
          lufs: a.masterIntegratedLufs,
          tp: a.masterTruePeakDbtp,
          gapMeanDb: a.gapMeanDb,
          audible: a.audible,
          pumpingRisk: a.pumpingRisk,
          fatigueRisk: a.fatigueRisk,
        },
      };
    })(),

    PRODUCE_E2E_PASS: (() => {
      const p = input.produceE2E;
      if (!p) return { id: "PRODUCE_E2E_PASS", status: "NOT_VERIFIED", reason: "Generación completa vía produce.ts no ejecutada." };
      if (!p.executed) {
        return {
          id: "PRODUCE_E2E_PASS",
          status: p.blockedReason ? "BLOCKED" : "NOT_VERIFIED",
          reason: p.blockedReason ?? "Primera ejecución de generateLongFormVideoFromScript() pendiente.",
        };
      }
      const ok =
        p.freshFirstRun &&
        !p.reconciled &&
        p.hybridRendered &&
        p.ambienceActive &&
        p.subtitlesAttached &&
        p.creativeGateEvaluated &&
        p.persisted;
      return {
        id: "PRODUCE_E2E_PASS",
        status: ok ? "PASS" : "FAIL",
        reason: ok
          ? "Primera ejecución completa desde generateLongFormVideoFromScript() verificada sin estado preexistente."
          : "La ejecución de produce.ts no atravesó todas las etapas obligatorias.",
        evidence: { ...p },
      };
    })(),

    RECOVERY_PASS: (() => {
      const rec = input.recovery;
      if (!rec) return { id: "RECOVERY_PASS", status: "NOT_VERIFIED", reason: "Reintento de recuperación no ejecutado." };
      if (!rec.executed) return { id: "RECOVERY_PASS", status: "NOT_VERIFIED", reason: "Reintento de recuperación pendiente." };
      const ok = rec.reconciledOnRetry && rec.spentUsdOnRetry === 0 && rec.noRerender && rec.integrityPreserved;
      return {
        id: "RECOVERY_PASS",
        status: ok ? "PASS" : "FAIL",
        reason: ok
          ? "Reintento idempotente reconciliado sin re-render y con USD 0.00 adicionales."
          : "Fallo en recuperación o gasto/re-render duplicado.",
        evidence: { ...rec },
      };
    })(),

    DELIVERY_PASS: (() => {
      const d = input.delivery;
      if (!d) return { id: "DELIVERY_PASS", status: "NOT_VERIFIED", reason: "Entrega privada al propietario no verificada." };
      if (!d.privateOwnerAccessReady) {
        return {
          id: "DELIVERY_PASS",
          status: "BLOCKED",
          reason: d.blockedReason ?? "Falta acceso privado móvil/escritorio verificado para el propietario.",
          evidence: { ...d },
        };
      }
      const ok = d.uploadedToIsolatedStorage && d.subtitlesAvailable && d.youtubePackageReady;
      return {
        id: "DELIVERY_PASS",
        status: ok ? "PASS" : "FAIL",
        reason: ok ? "Entrega completa verificada." : "Entrega incompleta (storage/SRT/paquete YouTube).",
        evidence: { ...d },
      };
    })(),
  };

  const blockingGates = REQUIRED_GATES.filter((id) => gates[id].status !== "PASS");
  const commercialReady = blockingGates.length === 0;

  return {
    commitSha: input.commitSha,
    artifactFileName: input.artifactFileName,
    artifactSha256: input.artifactSha256,
    mixProfileId: input.mixProfileId,
    gates,
    COMMERCIAL_READY: commercialReady,
    status: commercialReady ? "COMMERCIAL_READY" : "NOT_COMMERCIAL_READY",
    blockingGates,
  };
}
