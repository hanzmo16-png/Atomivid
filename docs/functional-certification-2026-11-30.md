# Functional certification and financial audit

Owner instruction (30 November 2026): certify demonstrated functionality independently of the later balance audit. Keep financial uncertainty visible and retain existing spending limits.

The AQL API, Command Center panel and workflow summary now expose three separate conclusions for each product:

| Conclusion | Evidence and limits |
| --- | --- |
| Observed UI and existing media | Authenticated read-only cycle, matching deployed/runner SHA, at most 75 minutes old; both mobile and desktop routes/layout, download, playback and full-file integrity must pass. Functional failures and missing required controls remain failures/pending. |
| New generation | Not evaluated by a read-only cycle. An existing playable file is not proof of a newly generated job. Requires a separate real campaign result. |
| Financial audit | Pending. Provider readiness is an observation, not a completed audit of balances, reservations and consumption. |

Only the exact `provider-readiness` check is excluded from the observed UI/media conclusion. Its financial, technical and unresolved diagnostic codes are reported separately; unfamiliar diagnostics remain unresolved. Historical cycles, original aggregate counts, exit codes, correction state, provider admission, STOP and spending caps are unchanged.

`certification.json` accompanies each newly executed AQL cycle, and the same projection appears in its GitHub step summary and in the authenticated Command Center API. This is a reporting projection, not a release authorization or a substitute for generation evidence.

## Verification

- Focused certification, queue model and panel-render suite: 27 passing tests.
- Next type generation and TypeScript check: passed.
- Projection applied to the authentic `cron-2026-11-30T13:00:00.000Z` cycle, completed at `2026-11-30T13:26:18.532Z`, on production `733a5c81c4915b204afe7b16bca1b760456cafdb`: all four products pass the observed UI/existing-media scope. New generation remains not evaluated; financial audit remains pending. This timestamped observation expires and does not override newer evidence.
- Read-only QA preflight: [run 46428720951](https://github.com/hanzmo16-png/Atomivid/actions/runs/46428720951), successful; authenticated QA access and existing campaign ledger read successfully. No new generation was performed by that preflight.
