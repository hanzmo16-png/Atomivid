-- 20261213200100_podcast_plan_quota.rollback.sql — deshace 20261213200100_podcast_plan_quota.sql (antes del rollback de 20261213200000).
begin;
drop trigger if exists podcast_studio_quota on public.podcast_studio_episodes;
drop function if exists public.podcast_studio_quota();
drop function if exists public.podcast_studio_minutes_used(uuid);
alter table public.podcast_studio_episodes drop constraint if exists podcast_studio_episodes_billable_minutes_check;
alter table public.podcast_studio_episodes drop constraint if exists podcast_studio_episodes_quota_limit_minutes_check;
alter table public.podcast_studio_episodes drop column if exists quota_limit_minutes;
alter table public.podcast_studio_episodes drop column if exists billable_minutes;
commit;
