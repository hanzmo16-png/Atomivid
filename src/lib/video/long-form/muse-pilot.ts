/** Experimental, provider-neutral comparison. This module cannot send any request.
 * Fal shares the wallet with Recraft/FLUX; no new alias or live adapter is registered.
 * All costs are integer US cents, never an observed balance or a reservation.
 */
import { billingAccountKey } from '../../supply/billing-account';
export const MUSE_PILOT = {
  id: 'muse-2-atomivid-20261218-v1',
  account: billingAccountKey('flux'),
  imageEndpoint: 'meta/muse-image-2',
  videoEndpoint: 'meta/muse-video-2/image-to-video',
  pricing: { verifiedAt: '2026-12-18', imageCents: 1, videoSecondCents: 8, sources: ['https://fal.ai/models/meta/muse-image-2', 'https://fal.ai/models/meta/muse-video-2/image-to-video'] },
  scenes: [
    { id: 'documentary', ratio: '16:9', seconds: 5, image: 'Cinematic documentary reconstruction of a limestone courtyard at dawn, ancient stone cutters, authentic tools, natural soft light, no text, no modern elements.', motion: 'Slow controlled dolly forward; fine dust and natural human movement; no cuts, distortions, dialogue, text or music.' },
    { id: 'reel', ratio: '9:16', seconds: 5, image: 'Vertical close-up of a mechanical watch on dark slate with reflected golden light, premium product photography, unbranded, no text.', motion: 'Slow macro orbit preserving the watch shape and visible dial; continuous smooth movement, no overlays, no dialogue or music.' },
    { id: 'educational', ratio: '16:9', seconds: 5, image: 'Educational visual of a rocky coastal landscape before a storm, realistic dark blue water and waves, a distant lighthouse, clear silhouette, no text.', motion: 'Gentle waves and moving clouds, stable horizon, restrained push in, no cuts, dialogue or music.' },
  ],
  // Preserve established baselines; reuse existing authorized assets, or separately quote missing runs.
  baselines: ['recraft', 'flux', 'existing-approved-motion-provider'],
  repetitions: 1,
  retries: 0,
  maxExperimentCents: 150,
} as const;

export const musePilotQuote = () => {
  const imageCount = MUSE_PILOT.scenes.length;
  const seconds = MUSE_PILOT.scenes.reduce((sum, s) => sum + s.seconds, 0);
  const providerCents = imageCount * MUSE_PILOT.pricing.imageCents + seconds * MUSE_PILOT.pricing.videoSecondCents;
  return { imageCount, seconds, providerCents, remainingCents: MUSE_PILOT.maxExperimentCents - providerCents, authorized: false as const, liveExecutable: false as const,
    blockers: ['CURRENT_PRICING_RECONFIRMATION', 'SHARED_FAL_ATOMIC_ADMISSION_UNVERIFIED', 'REAL_BALANCE_AND_RESERVATION_REQUIRED', 'BOUND_ALL_ANCILLARY_COSTS', 'APPROVED_REFERENCE_IMAGES_REQUIRED', 'EXPERIMENTAL_ADAPTER_NOT_ENABLED'] };
};

export type MuseSceneReceipt = { sceneId: string; outputSha256: string; actualCents: number; usableSeconds: number; score: number; criticalFailure: boolean };
/** Compares only validated receipts; incomplete, over-budget or failed quality is never a promotion.
 * Cost divided by accepted seconds includes rejected shots, not just successful generations.
 * Results are local evaluation, not authorization or production routing.
 */
export function evaluateMuseReceipts(receipts: readonly MuseSceneReceipt[]) {
  const valid = receipts.length === MUSE_PILOT.scenes.length && MUSE_PILOT.scenes.every(s => receipts.filter(r => r.sceneId === s.id).length === 1)
    && new Set(receipts.map(r => r.outputSha256)).size === receipts.length
    && receipts.every(r => /^[a-f0-9]{64}$/.test(r.outputSha256) && Number.isSafeInteger(r.actualCents) && r.actualCents > 0
      && Number.isFinite(r.usableSeconds) && r.usableSeconds >= 0 && r.usableSeconds <= (MUSE_PILOT.scenes.find(s => s.id === r.sceneId)?.seconds ?? 0)
      && Number.isInteger(r.score) && r.score >= 0 && r.score <= 100 && typeof r.criticalFailure === 'boolean');
  if (!valid) return { state: 'BLOCKED', actualCents: null, usableSeconds: null, centsPerUsableSecond: null, promotion: false as const };
  const actualCents = receipts.reduce((s, r) => s + r.actualCents, 0);
  const usableSeconds = receipts.filter(r => r.score >= 85 && !r.criticalFailure).reduce((s, r) => s + r.usableSeconds, 0);
  const state = actualCents <= MUSE_PILOT.maxExperimentCents && usableSeconds === musePilotQuote().seconds ? 'READY_FOR_BASELINE_COMPARISON' : 'FAIL';
  return { state, actualCents, usableSeconds, centsPerUsableSecond: usableSeconds > 0 ? actualCents / usableSeconds : null, promotion: false as const };
}
