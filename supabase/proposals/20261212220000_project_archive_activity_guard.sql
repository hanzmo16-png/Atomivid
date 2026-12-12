-- Prepared only; no production execution authorized. Existing archived rows/ledger are never rewritten.
begin;
-- Production already has this column; clean/offline schemas must match it without rewriting existing archives.
alter table public.video_requests add column if not exists archived_at timestamptz;
create or replace function public.set_owned_requests_archived(p_owner uuid, p_ids uuid[], p_archived boolean)
returns table(id uuid)
language plpgsql security definer set search_path = '' as $$
declare r record;
begin
  -- Service role only; owner must come from the authenticated server session.
  for r in select v.id from public.video_requests v where v.user_id = p_owner
      and v.id = any(p_ids) order by v.id limit 50 for update
  loop
    if p_archived and exists(select 1 from public.video_requests v where v.id=r.id and v.status='processing') then continue; end if;
    if p_archived and exists(select 1 from public.pi_paid_operations o where o.project_id=r.id::text
      and o.status in ('RESERVED','SUBMITTED','PROVIDER_JOB_RECORDED','RECONCILIATION_REQUIRED')) then continue; end if;
    return query update public.video_requests v set archived_at=case when p_archived then now() else null end
      where v.id=r.id and ((p_archived and v.archived_at is null) or (not p_archived and v.archived_at is not null)) returning v.id;
  end loop;
end $$;
revoke all on function public.set_owned_requests_archived(uuid,uuid[],boolean) from public,anon,authenticated;
grant execute on function public.set_owned_requests_archived(uuid,uuid[],boolean) to service_role;

-- Serialize paid admission with the same request row lock. Whichever wins, a charged live job stays visible:
-- admission first => archive sees the open operation; archive first => admission is refused before provider submission.
create or replace function public.request_paid_activity_archive_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
declare archived timestamptz;
begin
  if new.status not in ('RESERVED','SUBMITTED','PROVIDER_JOB_RECORDED','RECONCILIATION_REQUIRED')
    or new.project_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then return new; end if;
  select v.archived_at into archived from public.video_requests v where v.id=new.project_id::uuid for update;
  if found and archived is not null then raise exception 'REQUEST_ARCHIVED: restore project before paid admission' using errcode='23514'; end if;
  return new;
end $$;
revoke all on function public.request_paid_activity_archive_guard() from public,anon,authenticated;
drop trigger if exists request_paid_activity_archive_guard on public.pi_paid_operations;
create trigger request_paid_activity_archive_guard before insert or update of status on public.pi_paid_operations
for each row execute function public.request_paid_activity_archive_guard();
commit;
