# Native corrector contract — owner-authorized scope, technical HOLD

Status: HOLD. This document does not enable an executor. Keep native task Automation_59f94b8da0488191927ffdc612d86a9b paused. No replacement executor, indirect dispatch or review bypass. Current interactive Codex work is separately authorized and is not autonomous certification.

Repository: hanzmo16-png/Atomivid only. Allowed write branch: codex/aql-approved-policy-fix, created from an explicitly recorded production SHA. Read default branch and existing PRs/issue320 before claiming; do not duplicate tasks. Never modify claude/hola-sn3dxy, Premium, Grok or another agent's claimed files.

Exact code allowlist: `src/lib/mystery-shopper/quality-loop/policy.ts` and `src/lib/mystery-shopper/quality-loop/policy.test.ts`. Every other code path is denied. This initial contract only covers defects reproducible within those two files.

An approval must specify one existing defect ID, exact starting SHA, a subset of that allowlist, a maximum diff of 300 changed lines and the required tests. No glob, directory-wide, workflow, migration, auth, billing, secret, provider or infrastructure permission is implied. Without those concrete entries the executor remains blocked. UI files owned by Claude require authentic coordination first.

USD 0 additional. No provider generations, purchases, external paid API calls, new runners or expanded storage. No access to secret stores, environment bindings, service-role credentials, OAuth tokens, production databases or customer content. No permission to create credentials or elevate QA. No ledger reset. No production writes, migrations, merges or deployments.

Execution: one defect claim using existing CAS and module locks, 20-minute maximum attempt, one attempt per approval, no automatic retry or self-expansion of scope. Check kill switch before claim, before every write and before publication. On STOP/review denial, stop mutations, release the claim safely and record sanitized reason. Expired approval or lease ends execution. Never bypass review with another tool or executor.

Mandatory existing regression commands: `node --import tsx --test src/lib/mystery-shopper/quality-loop/loop.test.ts src/lib/mystery-shopper/quality-loop/admin.test.ts src/lib/mystery-shopper/quality-loop/store.test.ts src/lib/mystery-shopper/quality-loop/schedule.test.ts src/lib/mystery-shopper/quality-loop/readonly-inspection.test.ts`, `npx next typegen`, `npx tsc --noEmit`, and targeted lint. policy.test.ts/model.test.ts are not present in this production baseline; do not claim their execution. A newly authorized policy regression must be added for an eligible defect. All repository-required CI gates must also succeed.

Required evidence: reproduce defect offline, implement bounded correction, run affected adversarial tests plus types and lint, inspect diff for prohibited files, record base/head SHA, SHA-256 backup and successful clean restore. Open/update the existing PR to READY only if every required CI gate passes; record exact check-run URLs. Do not close a production defect until the authorized deployed fix SHA is served and its original check genuinely revalidates. Recurrent findings reopen the same defect lineage.

Approval of this contract alone does not authorize an individual run, merge, migration or deployment. Sensitive operations require a separate express approval naming the operation and exact SHA. Any denied automatic review remains effective; owner approval does not imply technical activation or override that review. Authentic run evidence and ACK are mandatory before claiming executor operation.
