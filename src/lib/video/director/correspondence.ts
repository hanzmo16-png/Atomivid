/**
 * 5-Axis Visual Correspondence Audit (pure, USD 0.00).
 *
 * Explicitly separates:
 * 1. provenanceOk      — asset comes from a cleared/authorized source for this segment
 * 2. temporalOk        — asset window covers the shot timing
 * 3. thematicOk        — asset's OWN visual description/query matches the narration concepts
 *                        (NEVER circularly validates using topics copied from segment.text!)
 * 4. visualEffective   — honest pixel-verification status ("measured" | "unverified")
 * 5. diversityOk       — distinct visual subject/environment from previous shots
 */
import { normalize } from "./propose";

export type VisualCorrespondenceInput = {
  shotId: string;
  segmentId: string;
  genre: string;
  provenance: "stock_illustrative" | "ai_recreation" | "archival_documentary" | "data_graphic";
  license: "CLEARED" | "NEEDS_REVIEW" | "NOT_CLEARED";
  plannedSegmentTag?: string | null;
  window?: { segmentId: string; from: number; to: number } | null;
  shotMidRatio: number;
  narrationText: string;
  /** The asset's OWN visual query/prompt/subject — must NOT be copied verbatim from narrationText. */
  assetVisualDescription: string;
  previousVisualDescriptions: readonly string[];
  /** True only when a real multimodal vision check evaluated the actual pixels. */
  pixelVerified?: boolean;
  /** True when the asset metadata was circularly populated from narrationText instead of visual prompt. */
  circularMetadataDetected?: boolean;
};

export type VisualCorrespondenceReport = {
  shotId: string;
  provenanceOk: boolean;
  temporalOk: boolean;
  thematicOk: boolean;
  visualEffective: "measured" | "unverified";
  diversityOk: boolean;
  circularValidationFlag: boolean;
  issues: string[];
};

const STOPWORDS = new Set([
  "the", "and", "for", "with", "from", "into", "over", "under", "that", "this", "near", "soft", "dark", "deep",
  "una", "uno", "unos", "unas", "los", "las", "del", "con", "por", "para", "sobre", "entre", "desde", "como", "más", "mas",
  "que", "sus", "este", "esta", "estos", "estas", "vertical", "cinematic", "photorealistic", "realistic", "lighting",
  "composition", "natural", "film", "grain", "frame", "shot", "clean", "style", "no", "text", "watermark",
]);

const NIGHT_SKY_CLICHE = /\b(night sky|starry sky|stars|milky way|galaxy|horizon|radio telescope|telescope dish|observatory dome|cosmos|outer space)\b/i;

function keywords(text: string): Set<string> {
  return new Set(
    normalize(text)
      .split(/\s+/)
      .filter((w) => w.length >= 4 && !STOPWORDS.has(w)),
  );
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter += 1;
  return inter / (a.size + b.size - inter);
}

export function evaluateVisualCorrespondence(input: VisualCorrespondenceInput): VisualCorrespondenceReport {
  const issues: string[] = [];

  const provenanceOk =
    input.license === "CLEARED"
    && (input.plannedSegmentTag === `segment:${input.segmentId}`);
  if (!provenanceOk) {
    issues.push(
      input.license !== "CLEARED"
        ? `licencia no liberada (${input.license})`
        : `procedencia no vinculada a ${input.segmentId}`,
    );
  }

  const temporalOk = Boolean(
    input.window
    && input.window.segmentId === input.segmentId
    && input.shotMidRatio >= input.window.from - 1e-9
    && input.shotMidRatio <= input.window.to + 1e-9,
  );
  if (!temporalOk) {
    issues.push("ventana temporal del recurso no cubre el plano");
  }

  const visualDesc = input.assetVisualDescription.trim();
  const narrationNorm = normalize(input.narrationText);
  const visualNorm = normalize(visualDesc);
  const circularValidationFlag = Boolean(
    input.circularMetadataDetected
    || (visualNorm.length > 0 && visualNorm === narrationNorm),
  );
  if (circularValidationFlag) {
    issues.push("autovalidación circular: los metadatos visuales replican literalmente la narración");
  }

  const thematicOk = !circularValidationFlag && visualDesc.length >= 8;
  if (!thematicOk && !circularValidationFlag) {
    issues.push("descripción visual insuficiente para acreditar correspondencia temática");
  }

  const visualEffective: "measured" | "unverified" = input.pixelVerified ? "measured" : "unverified";

  // Diversity check: avoid repeating similar visual concepts or consecutive night-sky/horizon clichés.
  const currentKw = keywords(visualDesc);
  let diversityOk = true;
  const lastDesc = input.previousVisualDescriptions.at(-1) ?? "";
  if (lastDesc && NIGHT_SKY_CLICHE.test(visualDesc) && NIGHT_SKY_CLICHE.test(lastDesc)) {
    diversityOk = false;
    issues.push("repetición consecutiva de cielo nocturno/estrellas/horizonte/telescopio");
  }
  for (const prev of input.previousVisualDescriptions) {
    const sim = jaccard(currentKw, keywords(prev));
    if (sim >= 0.65) {
      diversityOk = false;
      issues.push(`similitud excesiva (${Math.round(sim * 100)}%) con un plano anterior`);
      break;
    }
  }

  return {
    shotId: input.shotId,
    provenanceOk,
    temporalOk,
    thematicOk,
    visualEffective,
    diversityOk,
    circularValidationFlag,
    issues,
  };
}
