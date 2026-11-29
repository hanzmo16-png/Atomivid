import { createHash } from "node:crypto";

/**
 * Producer attestation for a final media file (#320, full-file-integrity). Written as a tiny sidecar next to
 * the object so the quality loop can compare a single full streaming read against it, and afterwards rely on
 * metadata only. Reels had no recorded digest (Long Form, Audio and Podcast video already record theirs).
 */
export type OutputAttestation = { version: 1; algorithm: "sha256"; sha256: string; bytes: number; contentType: string; object: string };

export function attestOutput(object: string, buffer: Buffer, contentType: string): OutputAttestation {
  return { version: 1, algorithm: "sha256", sha256: createHash("sha256").update(buffer).digest("hex"), bytes: buffer.byteLength, contentType, object };
}

export const attestationPath = (object: string) => `${object}.sha256.json`;
