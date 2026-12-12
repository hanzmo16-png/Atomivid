# PR438: correction gate

- Concurrent create inserts a deterministic owner/key primary key; unique conflicts return the committed winner without overwriting its spec/estimate. Legacy-key lookups no longer expire after 24h.
- Script quotes include the maximum adjusted block target, three full attempts and two extensions per block (extensions attach only to the accepted attempt). Input tokens remain an explicit assumption, so the UI labels this a modeled estimate; the daily budget is separate and cannot hide a larger quote.
- Bulk archive retains all submitted selections for the omitted count; at most50 valid unique IDs are written.
- Archive uses a service-role-only transaction locking each request and checking active paid operations. Paid admission locks the same row and refuses an archived request. No ledger records/reservations/files are deleted. Existing archives are not rewritten.
- Prepared SQL: `supabase/proposals/20261212220000_project_archive_activity_guard.sql`. It must be separately approved/applied before the archive feature can write; absence fails closed. Rollback lives in `supabase/rollbacks/20261212220000_project_archive_activity_guard.rollback.sql`. Pause archive actions before coordinated app/SQL rollback; preserve every financial reservation.
- Clean E2E schemas lacked video_requests.archived_at even though production already has it: add it IF NOT EXISTS in the prepared proposal, preserving every existing archive; do not drop it on rollback.
- Fix compact-card regression by retaining the existing pending script action and script-ready review/configuration action. No financial checks are bypassed.
- E2E remains real browser navigation over local fixtures/providers only. Updated selectors scope the classic form and follow the current four-screen wizard contract; no original scenario is removed.
- No production migration, merge, deploy, paid generation or corrector/WhatsApp/Vigilante changes are part of this delivery. Two branch exclusions prevent automatic Preview builds.

The existing official automatic applicator flags the literal UPDATE public.video_requests inside the new RPC definition. This gate is preserved, not hidden via SQL formatting. Its documented path requires explicit human review and a separately authorized reviewed mechanism; do not run the automatic applicator or another route to bypass that review. No production SQL is executed by this PR.
