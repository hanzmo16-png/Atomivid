begin;
-- Roll back the application archive feature together: old unrestricted archive code must not resume.
-- No archived rows, ledger entries, financial reservations or files are modified.
drop trigger if exists request_archive_activity_guard on public.video_requests;
drop function if exists public.request_archive_activity_guard();
drop trigger if exists request_paid_activity_archive_guard on public.pi_paid_operations;
drop function if exists public.request_paid_activity_archive_guard();
drop function if exists public.set_owned_requests_archived(uuid,uuid[],boolean);
commit;
