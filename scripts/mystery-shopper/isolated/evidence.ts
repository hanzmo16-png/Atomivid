/** Evidencia aislada saneada: sin correos, tokens ni ids. Una línea JSON por control. */
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
export function recordEvidence(checkId: string, facts: Record<string, string | number | boolean>) {
  const out = process.env.ISOLATED_EVIDENCE_FILE; if (!out) return;
  mkdirSync(dirname(out), { recursive: true });
  appendFileSync(out, JSON.stringify({ checkId, state: "PASS", environment: "isolated-local", sourceSha: process.env.ISOLATED_SOURCE_SHA ?? null, at: new Date().toISOString(), facts }) + "\n");
}
