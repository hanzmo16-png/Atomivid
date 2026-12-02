# QA production-context integration (synthetic, local only)

Uses the existing disposable Podcast harness: PostgreSQL 17 on55692, gateway54821, Next3300, its two synthetic users. No Google/provider credentials or production data. Start that harness with its documented dependencies and local migration baseline; export `BETA_QA_USER_IDS=11111111-1111-4111-8111-111111111111` and a40hex `VERCEL_GIT_COMMIT_SHA` to its Next process. No real environment changes.

```sh
export CONTEXT_E2E_ACK=SYNTHETIC_LOCAL_ONLY
export CONTEXT_E2E_PG_URL=postgres://postgres@127.0.0.1:55692/atomivid
# Existing pinned harness dependencies, not a new download:
export HARNESS_PG_MODULE=/absolute/path/to/harness/node_modules/pg
export PLAYWRIGHT_MODULE=/absolute/path/to/harness/node_modules/playwright/index.mjs
export E2E_CHROME=/absolute/path/to/chromium
node --import tsx scripts/harness/e2e/quality-context/seed.ts
node scripts/harness/e2e/quality-context/context-e2e.mjs
```

Expected: one seed PASS and11 browser/API assertions. No content generation. The browser test is fixed to localhost3300 and only authenticates synthetic users; POST of the new read-only route must return405. The seed refuses nonlocal databases, wrong port/name, missing explicit ACK and ID collisions. It mutates only the designated synthetic harness row, never certified sources or a production database.

Confirm the script AFTER its JSONB round-trip, matching Configure/Confirm. Precomputing its hash from the pre-Storage object produces a legitimately rejected fixture when nested key order changes. Do not weaken the production script guard to make that fixture pass.

KNOWN proves the captured confirmed Long Form attempt. Paid-envelope availability never proves free footage APIs, Storage or whole execution. Those remain UNKNOWN. Neither fixtures nor the readback guarantee atomicity or certify production generation. Stop only the harness's own registered PIDs and disposable PostgreSQL after testing.

Connection safety: the seed rejects URL query/fragment overrides, passwords and other roles. It passes a literal127.0.0.1:55692/atomivid/postgres configuration to the PG SDK, never a connectionString or PGHOST. `seed-offline.test.mjs` runs the real seed control flow with disconnected SDK doubles and never contacts a database.
