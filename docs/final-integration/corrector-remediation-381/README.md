# #381: proposed remediation of #364 — native HOLD retained

Source proposal: e02f401770a7fe5e86ed706dcb33cb44734934b9. Production base: 35ec18fa0712b7a68e105cf36a2c5a2cbd09f63d.

This isolated patch imports the original scope checker and its tests, corrects approval provenance, and proposes an independently non-bypassable history/deletion policy. Original sources and initial unsafe-acceptance reproduction remain preserved outside this branch. No active workflow, ruleset, identity, native automation, production configuration or financial records are changed.

Approval is now loaded from the immutable BASE_SHA Git object. Missing or malformed base approvals fail closed. Both SHA inputs require full lowercase 40-character commit IDs. An untracked or replaced worktree approval cannot grant authorization. The genuine Git regression has been corrected: the owner approval must be committed on BASE, while startSha points to the approved source ancestor. Approval commit and source start cannot be self-referential identical commits.

All proposed rulesets are disabled. App creation/update bypass is separated from non-fast-forward/deletion restrictions with no bypass actor. This is a proposal validation, not a native negative-push test. No rulesets should be applied without independent review and applicable configuration authorization.

Run with the repository's locked tsx dependency:

    node --import tsx --test scripts/corrector/scope-check.test.ts scripts/corrector/ruleset-proposal.test.ts

Observed: 8 PASS, 0 FAIL, 0 SKIP. These are synthetic Git/checker/policy tests; no native corrector or financial/provider operation occurred.

Remaining mandatory gates: reconcile corrector/<defect> with the existing approved branch contract; dedicated capability identity and removal of shared write routes; enforce path restrictions before writes; trusted kill switch, expiry and one-use attempt supervisor; required test execution attestation; independent Claude review and formal platform review. Branch CI checks alone do not confine executor capabilities. Native HOLD remains.


## 30-Nov: Claude review remediation, still disabled

Production baseline b204a89317d959cd1d8c857b3e67b493a3acf8d3. This patch preserves the existing native branch contract: only codex/aql-approved-policy-fix, not corrector/**. DEFECT_ID is separately validated. BASE_REF must equal the repository default branch and BASE_SHA must match its trusted origin remote-tracking tip. The workflow supplying these inputs and reference must itself come from the trusted default checkout; arbitrary local refs or a caller's string assertion are not platform attestation. The JSON approver field is an assertion, not authenticated identity: enforced default-branch authorization remains a separate mandatory gate.

R3 excludes only the exact native branch and exact AQL state branch. R4 preserves creation/update by GitHub Actions (App15368 observed from actual production check-run metadata) and the admin role on automation/quality-loop-state. A separate no-bypass history rule protects BOTH branches from deletion and force-push. The corrector App never receives a state-branch bypass. No automation/** exception is introduced. Models exercise hypothetical activation for Actions, native App and unapproved branches; no ruleset has actually been changed. All proposed rulesets remain disabled and native permission/installation checks remain required before application.

Scope checks also reject executable, symlink, submodule and deletion modes and disable Git external-diff/textconv when reading changes. These checks are post-diff validation, not an enforcement boundary preventing the native executor from writing files or using other tools beforehand.

Current native interface supports title/prompt/schedule/timezone/enabled edits, not per-task tool ACLs, per-file write ACLs, credential isolation, an enforceable20-minute supervisor or one-use capability consumption. Cloud instance configuration exposes repository/network/secret bindings, not those native controls. The paused native task currently inherits a different saved environment from this interactive instance. No environment or secret binding was modified. A safe patch proposal is not an authorization to enable that native task.

The disabled corrector-scope.yml.txt replaces the old #364 invocation, which cannot call the hardened checker because it lacks BASE_REF/DEFECT_ID and uses a different branch. The reviewed example reads the checker and dependencies from the base, validates the exact repository/branches before checkout, fetches the head as Git objects only, and selects a committed approval via a bounded defect ID in an [AQL defect-id] PR title. The title is not owner authorization. The origin reference must come from the authenticated repository checkout. It is intentionally NOT installed: required-check provenance and pre-write native confinement still need effective platform/identity review. It neither creates a scheduler nor runs a corrector in CI.
