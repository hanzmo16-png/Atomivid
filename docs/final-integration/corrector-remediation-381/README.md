# #381: proposed remediation of #364 — native HOLD retained

Source proposal: e02f401770a7fe5e86ed706dcb33cb44734934b9. Production base: 35ec18fa0712b7a68e105cf36a2c5a2cbd09f63d.

This isolated patch imports the original scope checker and its tests, corrects approval provenance, and proposes an independently non-bypassable history/deletion policy. Original sources and initial unsafe-acceptance reproduction remain preserved outside this branch. No active workflow, ruleset, identity, native automation, production configuration or financial records are changed.

Approval is now loaded from the immutable BASE_SHA Git object. Missing or malformed base approvals fail closed. Both SHA inputs require full lowercase 40-character commit IDs. An untracked or replaced worktree approval cannot grant authorization. The genuine Git regression has been corrected: the owner approval must be committed on BASE, while startSha points to the approved source ancestor. Approval commit and source start cannot be self-referential identical commits.

All proposed rulesets are disabled. App creation/update bypass is separated from non-fast-forward/deletion restrictions with no bypass actor. This is a proposal validation, not a native negative-push test. No rulesets should be applied without independent review and applicable configuration authorization.

Run with the repository's locked tsx dependency:

    node --import tsx --test scripts/corrector/scope-check.test.ts scripts/corrector/ruleset-proposal.test.ts

Observed: 8 PASS, 0 FAIL, 0 SKIP. These are synthetic Git/checker/policy tests; no native corrector or financial/provider operation occurred.

Remaining mandatory gates: reconcile corrector/<defect> with the existing approved branch contract; dedicated capability identity and removal of shared write routes; enforce path restrictions before writes; trusted kill switch, expiry and one-use attempt supervisor; required test execution attestation; independent Claude review and formal platform review. Branch CI checks alone do not confine executor capabilities. Native HOLD remains.
