# Long Form: funded capacity admission

Prepared SQL stays in proposals until explicitly approved, matching its dependency on the deployed Audio accounting contract. The isolated audio-supply harness applies it after that contract, not before.

Prepared against production `7c0409baaea051854e79900e8536ac41eb701a84`. Not applied or deployed by this change.

The account-wide Anthropic policy is 20 requests/day, daily USD20, monthly USD150, concurrency1. These are internal settings, not Anthropic API limits. The current documentary plan can require77 requests. A fixed account-wide20 therefore cannot admit its worst case or multiple customers.

Before a NEW job is queued, use the same effective-price/call calculator as the visible quote and the existing readiness adapter. Then reserve its Anthropic monetary envelope atomically through `pi_internal.reserve_supply_envelope`, using the existing ledger, policy locks and reservation table. A missing migration fails closed before provider work. Each worker invocation repeats the idempotent reservation, which survives restart. A completed job releases its remaining envelope; a lost release response can be retried without generating again.

Only `anthropic/generate_script` operations on a canonical documentary scope with an OPEN funded envelope are exempt from the arbitrary account-wide daily count. Availability, uncertain requests, monetary daily/monthly/global caps, envelope remaining amounts, per-call CAS and concurrency are unchanged. Other products and unreserved calls keep the existing daily rule. Funded documentary calls are excluded only from that legacy quota calculation (including the Studio trigger), so finishing a documentary cannot consume another product's20 ordinary calls. The actual todayCalls metric is unchanged, as are every monetary, authorization and concurrency check. An unfunded documentary call is refused before submission. This is not an unlimited API authorization: code stages, provider limits and the funded envelope still bound execution. Tests admit80 local bookkeeping calls without modifying the global20 policy; no real provider requests were made.

The new RPCs are service-role-only. No browser can grant itself an envelope. The migration aborts if either audited SQL definition changed. It does not alter policies, wallets, secret bindings, ledger history, users, WhatsApp or the corrector. No new service, scheduler or ledger is introduced.

## Approval and deployment

1. Independently review this exact commit, mandatory CI, the full SQL diff and baseline hashes. Authorize the one prepared migration explicitly; no production SQL has been run here.
2. Back up current function definitions and verify them against `core-before.sql` / `envelope-before.sql` in the private delivery. Apply the prepared `supabase/proposals/20261212031000_documentary_funded_capacity.sql` through the official migration process, as one transaction; do not disable its guard or the official applicator.
3. Deploy the corresponding application only after gates/review. If the migration is absent, application admission blocks safely. Verify served SHA and an authenticated, non-billable preflight. No paid testing is included in this approval.
4. Before Hans clicks: refresh API-capable providers; confirm Anthropic's current account funding and actual API/model availability. Its old manual entry, even adjusted by the ledger, is not a fresh provider confirmation. Verify the complete plan (script, voice, images/clips, music, render, contingency, storage/transfer), not the USD6.92 default-model script estimate alone. Preserve the authorized USD20 production cap and USD21.50 integral cap; no increase is proposed.
5. A failed/uncertain request remains held and requires reconciliation. Do not start a second paid production or reset the ledger. Existing paid-response fingerprints, cache replay, SDK retry rules and editorial quality checks are untouched.

## Rollback

Pause only affected documentary starts through the existing operational procedure. Restore the exact backed-up core definition in one transaction and deploy the prior application version. Keep reservation rows and privileged RPCs until existing jobs/uncertain calls are reconciled; do not delete financial evidence or release uncertain operations as free. The original quota may pause jobs already above20; their cached outputs remain. Rollback was executed in the isolated PostgreSQL test, not production.

## Evidence boundaries

Local PostgreSQL uses actual audited core/envelope functions and fixture health/spend observations. It is not provider capacity certification. Production funding, native provider quotas, current full-plan cost and the customer UI start remain pending. No GO for real generation is asserted by a unit test or build.
