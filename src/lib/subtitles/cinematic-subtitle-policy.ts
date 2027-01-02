/**
 * ATOMIVID — Directriz permanente y obligatoria de subtítulos cinematográficos (#320).
 *
 * Aprobada por Hans (31-dic-2026) tras validar NEFILIM V3:
 *   1. Subtítulos visibles integrados (quemados) en el video final.
 *   2. Sincronización precisa con la narración (monótona, sin solapes).
 *   3. Ortografía y puntuación correctas (sin artefactos, etiquetas ni marcas huérfanas).
 *   4. Tipografía cinematográfica, elegante y legible (costo $0.00 en FFmpeg/ASS o Remotion).
 *   5. Posicionamiento seguro que no tapa rostros ni elementos visuales/UI importantes.
 *   6. Archivo SRT descargable adicional (sidecar).
 *   7. Verificación obligatoria fail-closed antes de entregar cualquier producción.
 *
 * Aplica a: Video Podcast, YouTube Long Form y Reels (sin aumentar costos).
 */

export type SubtitleFormat = "video-podcast" | "long-form" | "reels";

export type SubtitleCueInput = {
  startSeconds: number;
  endSeconds: number;
  text: string;
};

export type FormatSubtitleProfile = {
  format: SubtitleFormat;
  aspect: "16:9" | "9:16";
  width: number;
  height: number;
  fontName: string;
  fontSizePx: number;
  primaryColorAss: string;
  outlineColorAss: string;
  backColorAss: string;
  outlinePx: number;
  shadowPx: number;
  maxLines: number;
  maxCharsPerLine: number;
  minCueDurationSec: number;
  maxCueDurationSec: number;
  maxReadingSpeedCps: number;
  safeMarginBottomPct: number;
  safeMarginSidePct: number;
  burnedInRequired: true;
  downloadableSrtRequired: true;
  preDeliveryVerificationRequired: true;
  costImpactUsd: 0;
};

export const CINEMATIC_SUBTITLE_POLICY: Record<SubtitleFormat, FormatSubtitleProfile> = {
  "video-podcast": {
    format: "video-podcast",
    aspect: "16:9",
    width: 1920,
    height: 1080,
    fontName: "DejaVu Sans",
    fontSizePx: 44,
    primaryColorAss: "&H00FCFAF8", // off-white (#F8FAFC in BGR)
    outlineColorAss: "&H00120F0A", // deep charcoal
    backColorAss: "&H66000000", // subtle translucent box
    outlinePx: 2.5,
    shadowPx: 1.5,
    maxLines: 2,
    maxCharsPerLine: 44,
    minCueDurationSec: 0.6,
    maxCueDurationSec: 6.5,
    maxReadingSpeedCps: 22,
    safeMarginBottomPct: 0.075, // 81 px at 1080p: above player bar, below presenter faces
    safeMarginSidePct: 0.07,
    burnedInRequired: true,
    downloadableSrtRequired: true,
    preDeliveryVerificationRequired: true,
    costImpactUsd: 0,
  },
  "long-form": {
    format: "long-form",
    aspect: "16:9",
    width: 1920,
    height: 1080,
    fontName: "DejaVu Sans",
    fontSizePx: 44,
    primaryColorAss: "&H00FCFAF8",
    outlineColorAss: "&H00120F0A",
    backColorAss: "&H66000000",
    outlinePx: 2.5,
    shadowPx: 1.5,
    maxLines: 2,
    maxCharsPerLine: 44,
    minCueDurationSec: 0.6,
    maxCueDurationSec: 6.5,
    maxReadingSpeedCps: 22,
    safeMarginBottomPct: 0.075,
    safeMarginSidePct: 0.07,
    burnedInRequired: true,
    downloadableSrtRequired: true,
    preDeliveryVerificationRequired: true,
    costImpactUsd: 0,
  },
  reels: {
    format: "reels",
    aspect: "9:16",
    width: 1080,
    height: 1920,
    fontName: "DejaVu Sans",
    fontSizePx: 54,
    primaryColorAss: "&H00FCFAF8",
    outlineColorAss: "&H00120F0A",
    backColorAss: "&H70000000",
    outlinePx: 3.0,
    shadowPx: 2.0,
    maxLines: 2,
    maxCharsPerLine: 26,
    minCueDurationSec: 0.5,
    maxCueDurationSec: 4.5,
    maxReadingSpeedCps: 23,
    safeMarginBottomPct: 0.18, // 346 px at 1920p: clear of Reels/TikTok/Shorts UI & faces
    safeMarginSidePct: 0.08,
    burnedInRequired: true,
    downloadableSrtRequired: true,
    preDeliveryVerificationRequired: true,
    costImpactUsd: 0,
  },
};

export function getSubtitleProfile(format: SubtitleFormat): FormatSubtitleProfile {
  return CINEMATIC_SUBTITLE_POLICY[format];
}

/** Envuelve un cue en ≤ `maxLines` líneas equilibradas respetando límites de lectura. */
export function formatCueLines(rawText: string, maxCharsPerLine: number, maxLines = 2): string[] {
  const clean = rawText.replace(/\s+/g, " ").trim();
  if (!clean) return [];
  if (clean.length <= maxCharsPerLine) return [clean];

  const words = clean.split(" ");
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    const candidate = cur ? `${cur} ${w}` : w;
    if (candidate.length <= maxCharsPerLine || !cur) {
      cur = candidate;
    } else {
      lines.push(cur);
      cur = w;
      if (lines.length === maxLines - 1) {
        // Put remaining words on the last line and break so we never exceed maxLines
        break;
      }
    }
  }
  const consumed = lines.join(" ").split(/\s+/).filter(Boolean).length;
  const rest = words.slice(consumed).join(" ");
  if (rest) lines.push(rest);
  return lines.slice(0, maxLines);
}

/** Revisa ortografía básica, puntuación y limpieza de artefactos en un cue. */
export function lintSubtitleText(text: string): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const t = text.trim();
  if (!t) {
    errors.push("Subtítulo vacío");
    return { errors, warnings };
  }
  if (/<\s*\/?\s*(font|b|i|u|span|div)\b/i.test(t) || /\*\*|\{\{|\}\}|\[pause\]|\[silencio\]/i.test(t)) {
    errors.push(`Etiqueta o marcador sin limpiar en subtítulo: "${t.slice(0, 60)}"`);
  }
  if (/\b(undefined|null|NaN|TODO)\b/.test(t)) {
    errors.push(`Token inválido detectado en subtítulo: "${t.slice(0, 60)}"`);
  }
  if (/\s+[,.;:!?]/.test(t)) {
    warnings.push(`Espacio antes de signo de puntuación: "${t.slice(0, 60)}"`);
  }
  if (/  +/.test(t)) {
    warnings.push(`Espacios múltiples consecutivos: "${t.slice(0, 60)}"`);
  }
  const openQ = (t.match(/¿/g) ?? []).length;
  const closeQ = (t.match(/\?/g) ?? []).length;
  if (openQ !== closeQ) {
    warnings.push(`Signos de interrogación desbalanceados (¿=${openQ}, ?=${closeQ})`);
  }
  const openE = (t.match(/¡/g) ?? []).length;
  const closeE = (t.match(/!/g) ?? []).length;
  if (openE !== closeE) {
    warnings.push(`Signos de exclamación desbalanceados (¡=${openE}, !=${closeE})`);
  }
  return { errors, warnings };
}

function fmtAssTime(sec: number): string {
  const cs = Math.max(0, Math.round(sec * 100));
  const h = Math.floor(cs / 360000);
  const m = Math.floor((cs % 360000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  const r = cs % 100;
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(r).padStart(2, "0")}`;
}

function escapeAssText(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/\{/g, "\\{").replace(/\}/g, "\\}").replace(/\r?\n/g, "\\N");
}

/** Genera un archivo ASS cinematográfico listo para quemar en FFmpeg (`$0.00`). */
export function buildCinematicAss(format: SubtitleFormat, cues: readonly SubtitleCueInput[]): string {
  const p = getSubtitleProfile(format);
  const marginV = Math.round(p.height * p.safeMarginBottomPct);
  const marginLR = Math.round(p.width * p.safeMarginSidePct);

  const header = [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${p.width}`,
    `PlayResY: ${p.height}`,
    "WrapStyle: 0",
    "ScaledBorderAndShadow: yes",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: Cinema,${p.fontName},${p.fontSizePx},${p.primaryColorAss},${p.primaryColorAss},${p.outlineColorAss},${p.backColorAss},-1,0,0,0,100,100,0.4,0,3,${p.outlinePx},${p.shadowPx},2,${marginLR},${marginLR},${marginV},1`,
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
  ];

  const events = cues.map((cue) => {
    const lines = formatCueLines(cue.text, p.maxCharsPerLine, p.maxLines);
    const body = lines.map(escapeAssText).join("\\N");
    return `Dialogue: 0,${fmtAssTime(cue.startSeconds)},${fmtAssTime(cue.endSeconds)},Cinema,,0,0,0,,${body}`;
  });

  return [...header, ...events, ""].join("\n");
}

/** Filtro FFmpeg seguro para quemar subtítulos ASS en una sola pasada (`$0.00`). */
export function buildBurnedSubtitleFilter(assFilePath: string): string {
  const escaped = assFilePath.replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "\\'");
  return `ass='${escaped}'`;
}

export type SubtitleDeliveryAudit = {
  ok: boolean;
  format: SubtitleFormat;
  cueCount: number;
  burnedInPresent: boolean;
  downloadableSrtPresent: boolean;
  maxLinesObserved: number;
  maxLineLengthObserved: number;
  errors: string[];
  warnings: string[];
  costImpactUsd: 0;
};

/**
 * Verificación obligatoria fail-closed antes de entregar cualquier producción
 * (Video Podcast, YouTube Long Form o Reels).
 */
export function verifySubtitlesBeforeDelivery(input: {
  format: SubtitleFormat;
  cues: readonly SubtitleCueInput[];
  durationSeconds: number;
  burnedInPresent: boolean;
  downloadableSrtContent: string | null | undefined;
  marginBottomPct?: number;
}): SubtitleDeliveryAudit {
  const p = getSubtitleProfile(input.format);
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!input.burnedInPresent) {
    errors.push(`Subtítulos integrados (quemados) obligatorios ausentes en ${input.format}.`);
  }

  const srt = input.downloadableSrtContent?.trim() ?? "";
  const downloadableSrtPresent = srt.length > 0 && srt.includes("-->");
  if (!downloadableSrtPresent) {
    errors.push(`Archivo SRT descargable obligatorio ausente o inválido en ${input.format}.`);
  }

  if (typeof input.marginBottomPct === "number") {
    const minSafe = input.format === "reels" ? 0.12 : 0.05;
    if (input.marginBottomPct < minSafe) {
      errors.push(`Margen inferior inseguro (${(input.marginBottomPct * 100).toFixed(1)}% < ${(minSafe * 100).toFixed(1)}%): riesgo de tapar UI o elementos clave.`);
    }
  }

  if (!Number.isFinite(input.durationSeconds) || input.durationSeconds <= 0) {
    errors.push("Duración de video inválida para validar sincronización de subtítulos.");
  }

  if (input.cues.length === 0) {
    errors.push("No hay subtítulos para verificar (0 cues).");
  }

  let prevEnd = -Infinity;
  let maxLinesObserved = 0;
  let maxLineLengthObserved = 0;

  for (let i = 0; i < input.cues.length; i++) {
    const c = input.cues[i];
    const idx = i + 1;
    if (!Number.isFinite(c.startSeconds) || !Number.isFinite(c.endSeconds) || c.startSeconds < 0 || c.endSeconds <= c.startSeconds) {
      errors.push(`Cue ${idx} tiene rango temporal inválido (${c.startSeconds}–${c.endSeconds}).`);
    }
    if (c.startSeconds + 1e-3 < prevEnd) {
      errors.push(`Cue ${idx} se solapa con el anterior (${c.startSeconds.toFixed(2)} < ${prevEnd.toFixed(2)}).`);
    }
    if (Number.isFinite(input.durationSeconds) && c.endSeconds > input.durationSeconds + 0.25) {
      errors.push(`Cue ${idx} termina fuera de la duración (${c.endSeconds.toFixed(2)}s > ${input.durationSeconds.toFixed(2)}s).`);
    }
    prevEnd = Math.max(prevEnd, c.endSeconds);

    const lint = lintSubtitleText(c.text);
    for (const e of lint.errors) errors.push(`Cue ${idx}: ${e}`);
    for (const w of lint.warnings) warnings.push(`Cue ${idx}: ${w}`);

    if (i > 0) {
      const prevNorm = input.cues[i - 1].text.replace(/\s+/g, " ").trim().toLowerCase();
      const curNorm = c.text.replace(/\s+/g, " ").trim().toLowerCase();
      if (curNorm && curNorm === prevNorm && c.startSeconds - input.cues[i - 1].endSeconds < 0.5) {
        errors.push(`Cue ${idx} duplica el subtítulo anterior ("${c.text.trim().slice(0, 40)}").`);
      }
    }

    const lines = c.text.includes("\n")
      ? c.text.split("\n").map((l) => l.trim()).filter(Boolean)
      : formatCueLines(c.text, p.maxCharsPerLine, p.maxLines);
    maxLinesObserved = Math.max(maxLinesObserved, lines.length);
    for (const l of lines) {
      maxLineLengthObserved = Math.max(maxLineLengthObserved, l.length);
      if (l.length > p.maxCharsPerLine + 12) {
        errors.push(`Cue ${idx} contiene línea demasiado larga (${l.length} > ${p.maxCharsPerLine + 12} caracteres): riesgo de texto cortado o fuera de pantalla.`);
      }
    }
    if (lines.length > p.maxLines) {
      errors.push(`Cue ${idx} excede el máximo obligatorio de ${p.maxLines} líneas (${lines.length}).`);
    }

    const dur = c.endSeconds - c.startSeconds;
    if (dur > 0 && c.text.trim().length / dur > p.maxReadingSpeedCps + 4) {
      warnings.push(`Cue ${idx} supera velocidad de lectura recomendada (${(c.text.trim().length / dur).toFixed(1)} cps).`);
    }
  }

  return {
    ok: errors.length === 0,
    format: input.format,
    cueCount: input.cues.length,
    burnedInPresent: input.burnedInPresent,
    downloadableSrtPresent,
    maxLinesObserved,
    maxLineLengthObserved,
    errors,
    warnings,
    costImpactUsd: 0,
  };
}

export class CinematicSubtitleError extends Error {
  constructor(
    message: string,
    readonly audit?: SubtitleDeliveryAudit,
  ) {
    super(message);
    this.name = "CinematicSubtitleError";
  }
}

function fmtSrtTime(sec: number): string {
  const ms = Math.max(0, Math.round(sec * 1000));
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  const r = ms % 1000;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(r).padStart(3, "0")}`;
}

/** Serializador SRT canónico y determinístico compartido por los tres motores (`$0.00`). */
export function buildSrtFromCues(cues: readonly SubtitleCueInput[]): string {
  return cues
    .map((c, i) => `${i + 1}\n${fmtSrtTime(c.startSeconds)} --> ${fmtSrtTime(c.endSeconds)}\n${c.text.trim()}\n`)
    .join("\n");
}

/**
 * Validación editorial ANTES de sintetizar voz (evita pagar TTS con etiquetas,
 * placeholders o texto corrupto). Falla cerrado con `CinematicSubtitleError`.
 */
export function validateEditorialSubtitlesBeforeTts(segments: readonly string[]): { ok: true; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  for (let i = 0; i < segments.length; i++) {
    const lint = lintSubtitleText(segments[i] ?? "");
    for (const e of lint.errors) errors.push(`Segmento ${i + 1}: ${e}`);
    for (const w of lint.warnings) warnings.push(`Segmento ${i + 1}: ${w}`);
  }
  if (errors.length > 0) {
    throw new CinematicSubtitleError(`SUBTITLE_EDITORIAL_PRE_TTS_FAILED: ${errors.join(" | ")}`);
  }
  return { ok: true, warnings };
}

/**
 * Puerta obligatoria fail-closed antes de entregar cualquier Video Podcast,
 * YouTube Long Form o Reel.
 */
export function assertSubtitlesReadyForDelivery(
  input: Parameters<typeof verifySubtitlesBeforeDelivery>[0],
): SubtitleDeliveryAudit {
  const audit = verifySubtitlesBeforeDelivery(input);
  if (!audit.ok) {
    throw new CinematicSubtitleError(
      `SUBTITLE_DELIVERY_BLOCKED (${input.format}): ${audit.errors.join(" | ")}`,
      audit,
    );
  }
  return audit;
}

/**
 * Segmenta cues largos (p. ej. un turno completo de diálogo) en sub-cues breves
 * sincronizados proporcionalmente, cada uno con ≤ 2 líneas y ≤ `maxCharsPerLine`.
 * Garantiza CERO pérdida de palabras (invariante estricto).
 */
export function segmentCuesPreservingWords(
  cues: readonly SubtitleCueInput[],
  format: SubtitleFormat,
): SubtitleCueInput[] {
  const p = getSubtitleProfile(format);
  const maxChunkChars = p.maxCharsPerLine * p.maxLines;
  const out: SubtitleCueInput[] = [];

  for (const cue of cues) {
    const clean = cue.text.replace(/\s+/g, " ").trim();
    if (!clean) continue;
    const words = clean.split(" ");
    const chunks: string[] = [];
    let cur = "";
    for (const w of words) {
      const next = cur ? `${cur} ${w}` : w;
      if (next.length <= maxChunkChars || !cur) {
        cur = next;
      } else {
        chunks.push(cur);
        cur = w;
      }
    }
    if (cur) chunks.push(cur);

    // Invariante: cero pérdida de palabras
    const outWords = chunks.join(" ").split(/\s+/).filter(Boolean);
    if (outWords.length !== words.length || outWords.some((w, i) => w !== words[i])) {
      throw new CinematicSubtitleError(`SUBTITLE_WORD_LOSS_DETECTED: "${clean.slice(0, 60)}"`);
    }

    const totalDur = Math.max(0.1, cue.endSeconds - cue.startSeconds);
    const totalChars = chunks.reduce((s, c) => s + c.length, 0) || 1;
    let cursor = cue.startSeconds;
    for (let i = 0; i < chunks.length; i++) {
      const isLast = i === chunks.length - 1;
      const chunkDur = isLast
        ? Math.max(0.05, cue.endSeconds - cursor)
        : Math.max(0.05, totalDur * (chunks[i].length / totalChars));
      const end = isLast ? cue.endSeconds : Math.min(cue.endSeconds, cursor + chunkDur);
      out.push({ startSeconds: cursor, endSeconds: end, text: chunks[i] });
      cursor = end;
    }
  }
  return out;
}

/**
 * Comprobación REAL sobre los píxeles del MP4 terminado (reemplaza afirmaciones
 * artificiales `burnedInPresent: true`). Compara la banda de subtítulos frente a
 * un MP4 de control si se entrega, o mide contraste/bordes reales en el cuadro
 * durante un intervalo con diálogo activo.
 */
export async function verifyBurnedSubtitlesInMp4(input: {
  mp4Path: string;
  controlMp4Path?: string;
  format: SubtitleFormat;
  width: number;
  height: number;
  sampleTimes: readonly number[];
  ffmpegBin?: string;
}): Promise<{
  ok: boolean;
  mode: "control_diff" | "single_frame_contrast";
  samples: Array<{ tSec: number; metric: number; faceDiffPct: number | null; passed: boolean }>;
}> {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const execFileAsync = promisify(execFile);
  const bin = input.ffmpegBin || process.env.FFMPEG_BIN || "ffmpeg";
  const p = getSubtitleProfile(input.format);

  const subBandY = Math.max(0, Math.round(input.height * (1 - p.safeMarginBottomPct - 0.16)));
  const subBandH = Math.max(16, Math.round(input.height * 0.16));
  const subCrop = `crop=${input.width}:${subBandH}:0:${subBandY}`;

  const faceX = Math.round(input.width * 0.35);
  const faceW = Math.round(input.width * 0.3);
  const faceY = Math.round(input.height * 0.22);
  const faceH = Math.round(input.height * 0.28);
  const faceCrop = `crop=${faceW}:${faceH}:${faceX}:${faceY}`;

  const readBand = async (file: string, t: number, crop: string): Promise<Buffer> => {
    const { stdout } = await execFileAsync(bin, [
      "-v", "error", "-ss", t.toFixed(2), "-i", file,
      "-frames:v", "1", "-vf", `${crop},format=gray`, "-f", "rawvideo", "pipe:1",
    ], { encoding: "buffer", maxBuffer: 25 * 1024 * 1024 });
    return stdout as Buffer;
  };

  const samples: Array<{ tSec: number; metric: number; faceDiffPct: number | null; passed: boolean }> = [];
  for (const t of input.sampleTimes) {
    const subA = await readBand(input.mp4Path, t, subCrop);
    if (input.controlMp4Path) {
      const subB = await readBand(input.controlMp4Path, t, subCrop);
      const n = Math.min(subA.length, subB.length);
      let changed = 0;
      for (let i = 0; i < n; i++) if (Math.abs(subA[i] - subB[i]) > 18) changed += 1;
      const subDiffPct = n ? Number(((changed / n) * 100).toFixed(3)) : 0;

      const faceA = await readBand(input.mp4Path, t, faceCrop);
      const faceB = await readBand(input.controlMp4Path, t, faceCrop);
      const fn = Math.min(faceA.length, faceB.length);
      let fChanged = 0;
      for (let i = 0; i < fn; i++) if (Math.abs(faceA[i] - faceB[i]) > 18) fChanged += 1;
      const faceDiffPct = fn ? Number(((fChanged / fn) * 100).toFixed(3)) : 0;

      samples.push({ tSec: t, metric: subDiffPct, faceDiffPct, passed: subDiffPct >= 0.2 && faceDiffPct <= 2.0 });
    } else {
      // Single-frame mode: count high-contrast horizontal glyph transitions inside the subtitle band
      let edges = 0;
      const total = Math.max(1, subA.length - 1);
      for (let i = 1; i < subA.length; i++) {
        if (Math.abs(subA[i] - subA[i - 1]) > 45) edges += 1;
      }
      const edgePct = Number(((edges / total) * 100).toFixed(3));
      samples.push({ tSec: t, metric: edgePct, faceDiffPct: null, passed: edgePct >= 0.15 });
    }
  }

  return {
    ok: samples.length > 0 && samples.every((s) => s.passed),
    mode: input.controlMp4Path ? "control_diff" : "single_frame_contrast",
    samples,
  };
}

/**
 * Impide acreditar un video utilizando un SRT perteneciente a otro video/versión.
 * Exige coincidencia explícita de identificador de origen y prohíbe fallbacks cruzados.
 */
export function assertSrtMatchesVideoSource(input: {
  expectedSourceId: string;
  srtSourceId: string | null | undefined;
  srtContent: string | null | undefined;
}): { ok: true; sourceId: string } {
  const expected = input.expectedSourceId.trim();
  const actual = input.srtSourceId?.trim() ?? "";
  if (!expected || !actual) {
    throw new CinematicSubtitleError(`SRT_PROVENANCE_MISSING: no existe SRT propio para "${expected || "desconocido"}".`);
  }
  if (actual !== expected) {
    throw new CinematicSubtitleError(
      `SRT_FOREIGN_SOURCE_REJECTED: el SRT pertenece a "${actual}", no a "${expected}". Se prohíbe acreditar con subtítulos ajenos.`,
    );
  }
  if (!(input.srtContent?.trim() ?? "").includes("-->")) {
    throw new CinematicSubtitleError(`SRT_EMPTY_OR_INVALID: el SRT de "${expected}" está vacío o no contiene marcas de tiempo.`);
  }
  return { ok: true, sourceId: actual };
}



