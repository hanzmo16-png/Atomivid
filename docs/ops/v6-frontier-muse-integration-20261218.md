# V6 + Frontier + Muse — Integration 18 December 2026

## Provenance
- Frontier remote commit 82f66196f297db24e4b46dad8729fb0c2151562a, local tree afe470301368e0c740d2d0f45fc1e858f710f506.
- V6 reported candidate 8c5f87236ea2accef824295869921820fd876fd7 was fetched by exact SHA. Its tree differs from PR #446 head ac4a46fa2971b123a8b3906eaa7372930ca28212 only in 7 privacy guard/proposal files. Retained the newer PR #446 privacy guard and proposals; did not apply them to production.
- Archived V6 patch SHA256SUMS checked; applied to exact base b941593ef129af48a9f353f0c62ed16b465420da in separate worktree. Cherry-picked onto Frontier. Single conflict in generate-video.ts: preserve stricter V6 mastered audio, geometry, cadence, track length, complete decode and black-frame check, plus existing minimum narration duration without redundant full-file decode. Previous test fixture adjusted to support bundled older FFmpeg.
- No changes to default branch, live databases, production flags, commercial-release gates or Vercel configuration.

## Muse: expanded owner pilot, not general routing
Six independent scenes (two documentary, two Reel/advertising, two educational), one still and one 10-second 720p clip each. Total 60 seconds. Published USD 0.01/image and USD 0.08/sec current reference, USD 4.86 expected inference; USD 10 total pilot ceiling proposed under owner's 18-Dec instruction to run a controlled pilot without overly restricting it. No auto retries. Current actual spend not observed; this code makes no live calls unless a separate admitted runner invokes it.

Transport: real documented Fal queue API, exact account quote from current payload, no-retry header, request ID recorded before polling, bounded download, SHA-256, exact request billing event. Inexact price, unclear charge or unexpected output stops the session. Raw outputs must undergo technical QC and blinded human evaluation before comparing with baseline; transport download alone is not video QC. The renderer and production provider selection are unchanged. The original 3x5s plan in frontier-muse-20261218.md is superseded by this 6x10s plan.

Admission contract: before any provider request reserve whole session ceiling, before each request durable account-specific reservation of max(public tariff, exact account quote) +25%, then reconcile; hold on error/uncertainty. Only a real independently verified admission implementation can authorize it. Do not supply a mock or a boolean as a live gate. No CLI or workflow bypass of the account-level reservation. A real pilot requires either an isolated Fal wallet with documented hard funding ceiling and exclusive one-shot lease, or a verified shared atomic account admission spanning production Recraft/FLUX/Muse and existing obligations. An API key by itself is not a separate wallet.

Read-only live Supabase inspection on 18-Dec: among Recraft, FLUX, Muse only Recraft has a policy row (enabled). No Muse policy or verified atomic shared wallet admission established. Fal connector is not connected; current environment has no FAL credentials. Actual generation therefore BLOCKED, no calls charged; pricing estimates are not proof of balance. Connect Fal and verify isolated pilot account or implement and certify the shared wallet admission before sending. Do not change production policy or auto-top-up to bypass.

Commands:
- npm run test:frontier-muse
- node --import tsx scripts/quality/frontier-muse.ts muse-plan
- npm run typecheck (after next typegen)
- npm run build

Source docs: https://fal.ai/models/meta/muse-image-2/api ; https://fal.ai/models/meta/muse-video-2/image-to-video/api ; https://fal.ai/docs/documentation/model-apis/pricing ; https://fal.ai/docs/documentation/model-apis/inference/queue
