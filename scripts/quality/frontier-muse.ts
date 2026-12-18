/** Offline entry point. It reads local files only; it never calls an API or writes state. */
import { readFileSync, createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { evaluateFrontierQuality, type Review } from '../../src/lib/mystery-shopper/quality-loop/frontier-quality';
import { MUSE_PILOT, musePilotQuote, evaluateMuseReceipts, type MuseSceneReceipt } from '../../src/lib/video/long-form/muse-pilot';
import type { Cycle } from '../../src/lib/mystery-shopper/quality-loop/model';
const [mode, path, reviewPath, assetPath, scriptPath] = process.argv.slice(2);
const sha256 = async (path: string) => { const hash = createHash('sha256'); for await (const chunk of createReadStream(path)) hash.update(chunk); return hash.digest('hex'); };
if (mode === 'muse-plan' && !path) console.log(JSON.stringify({ plan: MUSE_PILOT, quote: musePilotQuote() }, null, 2));
else if (mode === 'muse-evaluate' && path) console.log(JSON.stringify(evaluateMuseReceipts(JSON.parse(readFileSync(path, 'utf8')) as MuseSceneReceipt[]), null, 2));
else if (mode === 'review' && path && reviewPath && assetPath && scriptPath) {
  const cycle = JSON.parse(readFileSync(path, 'utf8')) as Cycle;
  const review = JSON.parse(readFileSync(reviewPath, 'utf8')) as Review;
  if (!['youtube', 'reels', 'video-podcast', 'audio-podcast'].includes(review.product)) throw new Error('INVALID_PRODUCT');
  void Promise.all([sha256(assetPath), sha256(scriptPath)]).then(([asset, script]) => {
    if (asset !== review.assetSha256 || script !== review.scriptSha256) throw new Error('LOCAL_REVIEW_FILE_HASH_MISMATCH');
    console.log(JSON.stringify({ source: 'local-review-not-production-attestation', result: evaluateFrontierQuality(cycle, review.product, new Date().toISOString(), review) }, null, 2));
  }).catch(error => { console.error((error as Error).message); process.exitCode = 1; });
} else throw new Error('Usage: frontier-muse.ts muse-plan | muse-evaluate receipts.json | review cycle.json review.json asset.mp4 script.txt');
