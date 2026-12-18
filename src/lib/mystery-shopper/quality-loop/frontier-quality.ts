/** ATOMIVID adaptation of FrontierCutBench, not an implementation or score of that benchmark.
 * Read-only L1 integrity from AQL; L2/L3 require a separate human review of the exact asset.
 * No generated sample, provider request, automatic repair, or financial admission. */
import type { Cycle, Product } from './model';

export const FRONTIER_RUBRIC_VERSION = 'atomivid-frontier/1';
export const FRONTIER_PASS_SCORE = 85;
const SHA256 = /^[a-f0-9]{64}$/;
const SHA = /^[a-f0-9]{40}$/;
export const isFreshAuthenticCycle = (cycle: Cycle | null | undefined, now: string): cycle is Cycle => {
  const age = cycle ? Date.parse(now) - Date.parse(cycle.finishedAt) : NaN;
  return !!cycle && cycle.scope === 'authenticated-readonly' && cycle.trigger !== 'fixture'
    && cycle.authenticated && cycle.spendUsd === 0 && SHA.test(cycle.sha ?? '') && cycle.sha === cycle.runnerSha
    && Number.isFinite(age) && age >= 0 && age <= 75 * 60_000;
};

type Status = 'PASS' | 'FAIL' | 'BLOCKED';
export const rubric = (product: Product) => [
  { id: 'script-alignment', tier: 'L2', weight: 20, critical: true },
  { id: 'narrative', tier: 'L2', weight: 15, critical: true },
  { id: product === 'audio-podcast' ? 'voice-continuity' : 'visual-continuity', tier: 'L2', weight: 15, critical: true },
  { id: 'voice-and-mix', tier: 'L2', weight: 15, critical: true },
  { id: product === 'audio-podcast' ? 'audio-editorial-direction' : 'cinematic-direction', tier: 'L3', weight: 20, critical: false },
  { id: product === 'video-podcast' ? 'lip-sync' : product === 'audio-podcast' ? 'speech-intelligibility' : 'subtitle-and-visual-legibility', tier: 'L2', weight: 5, critical: true },
] as const;

export type Review = { version: typeof FRONTIER_RUBRIC_VERSION; product: Product; cycleId: string; sourceSha: string; assetSha256: string; scriptSha256: string; reviewer: string; reviewedAt: string; criteria: { id: string; score: number; evidence: string; seconds: number }[] };
export type FrontierQuality = { technical: Status; reference: Status; creative: Status; score: number | null; overall: Status; assetSha256: string | null; reasons: string[] };

export function evaluateFrontierQuality(cycle: Cycle | null | undefined, product: Product, now: string, review?: Review): FrontierQuality {
  const result: FrontierQuality = { technical: 'BLOCKED', reference: 'BLOCKED', creative: 'BLOCKED', score: null, overall: 'BLOCKED', assetSha256: null, reasons: [] };
  if (!isFreshAuthenticCycle(cycle, now)) return { ...result, reasons: ['AUTHENTIC_FRESH_CYCLE_REQUIRED'] };
  const checks = cycle.checks.filter(c => c.product === product);
  const shared = ['qa-auth', 'deployed-sha', 'deployment-sha-stability'];
  if (!shared.every(id => cycle.checks.filter(c => c.product === 'account-nav' && c.id === id).length === 1 && cycle.checks.some(c => c.product === 'account-nav' && c.id === id && c.state === 'PASS'))) return { ...result, reasons: ['DEPLOYMENT_OR_AUTH_UNVERIFIED'] };
  const ids = ['download-sample', 'playback-sample', 'full-file-integrity'];
  if (ids.some(id => checks.filter(c => c.id === id).length !== 1)) return { ...result, reasons: ['INCOMPLETE_INTEGRITY_EVIDENCE'] };
  if (checks.some(c => ids.includes(c.id) && c.state === 'FAIL')) return { ...result, technical: 'FAIL', overall: 'FAIL', reasons: ['TECHNICAL_INTEGRITY_FAILED'] };
  const full = checks.find(c => c.id === 'full-file-integrity');
  const proof = full?.detail.match(/^complete-media\/1; SHA256=([a-f0-9]{64}); bytes=([1-9][0-9]*); object=[^;]+; verifiedAt=([^;]+); sourceSha=([a-f0-9]{40}); full audio\/video decode; duration=([0-9]+(?:\.[0-9]+)?)s; /);
  const duration = Number(proof?.[5]);
  if (!ids.every(id => checks.some(c => c.id === id && c.state === 'PASS')) || !proof || proof[4] !== cycle.sha || !Number.isFinite(duration) || duration <= 0 || !Number.isSafeInteger(Number(proof[2])) || !Number.isFinite(Date.parse(proof[3])) || Date.parse(proof[3]) > Date.parse(cycle.finishedAt)) return { ...result, reasons: ['COMPLETE_HASH_BOUND_MEDIA_REQUIRED'] };
  result.technical = 'PASS'; result.assetSha256 = proof[1];
  if (!review) return { ...result, reasons: ['HUMAN_REFERENCE_AND_CREATIVE_REVIEW_REQUIRED'] };
  const date = Date.parse(review.reviewedAt);
  const criteria = rubric(product);
  if (review.version !== FRONTIER_RUBRIC_VERSION || review.product !== product || review.cycleId !== cycle.id || review.sourceSha !== cycle.sha || review.assetSha256 !== proof[1] || !SHA256.test(review.scriptSha256) || typeof review.reviewer !== 'string' || !review.reviewer.trim() || !Number.isFinite(date) || date < Date.parse(proof[3]) || date > Date.parse(now) || !Array.isArray(review.criteria) || review.criteria.length !== criteria.length || !criteria.every(c => review.criteria.filter(r => r.id === c.id).length === 1)) return { ...result, reasons: ['REVIEW_IDENTITY_OR_COVERAGE_INVALID'] };
  const scored = criteria.map(c => ({ ...c, ...review.criteria.find(r => r.id === c.id)! }));
  if (scored.some(c => !Number.isInteger(c.score) || c.score < 0 || c.score > 100 || typeof c.evidence !== 'string' || c.evidence.trim().length < 12 || !Number.isFinite(c.seconds) || c.seconds < 0 || c.seconds >= duration)) return { ...result, reasons: ['REVIEW_SCORE_OR_TIMECODE_INVALID'] };
  // Every criterion is scored 0–100; L1 integrity contributes 10 points, but never substitutes for creative evidence.
  const score = 10 + scored.reduce((sum, c) => sum + c.score * c.weight / 100, 0);
  const tierPass = (tier: 'L2' | 'L3') => {
    const subset = scored.filter(c => c.tier === tier);
    return !subset.some(c => c.critical && c.score < 70) && subset.reduce((sum, c) => sum + c.weight * c.score, 0) / subset.reduce((sum, c) => sum + c.weight, 0) >= FRONTIER_PASS_SCORE;
  };
  const reference = tierPass('L2') ? 'PASS' : 'FAIL';
  const creative = tierPass('L3') ? 'PASS' : 'FAIL';
  const overall = reference === 'PASS' && creative === 'PASS' && score >= FRONTIER_PASS_SCORE ? 'PASS' : 'FAIL';
  return { ...result, reference, creative, score: Math.round(score * 100) / 100, overall, reasons: overall === 'FAIL' ? ['RUBRIC_THRESHOLD_OR_CRITICAL_CRITERION_FAILED'] : [] };
}
