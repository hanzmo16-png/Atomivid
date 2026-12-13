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
    if p_archived and exists(select 1 from public.pi_paid_operations o where lower(o.project_id)=r.id::text
      and o.status in ('RESERVED','SUBMITTED','PROVIDER_JOB_RECORDED','RECONCILIATION_REQUIRED')) then continue; end if;
    return query update public.video_requests v set archived_at=case when p_archived then now() else null end
      where v.id=r.id and ((p_archived and v.archived_at is null) or (not p_archived and v.archived_at is not null)) returning v.id;
  end loop;
end $$;
revoke all on function public.set_owned_requests_archived(uuid,uuid[],boolean) from public,anon,authenticated;
grant execute on function public.set_owned_requests_archived(uuid,uuid[],boolean) to service_role;

-- Enforce the invariant even for direct authenticated table updates, not only the application RPC.
create or replace function public.request_archive_activity_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.archived_at is not null and new.status='processing' and old.status is distinct from new.status then
    raise exception 'REQUEST_ARCHIVED: restore project before generation' using errcode='23514';
  end if;
  if old.archived_at is null and new.archived_at is not null and
    (old.status='processing' or new.status='processing' or exists(select 1 from public.pi_paid_operations o
      where lower(o.project_id)=new.id::text and o.status in ('RESERVED','SUBMITTED','PROVIDER_JOB_RECORDED','RECONCILIATION_REQUIRED'))) then
    raise exception 'REQUEST_ACTIVITY_IN_FLIGHT: active projects cannot be archived' using errcode='23514';
  end if;
  return new;
end $$;
revoke all on function public.request_archive_activity_guard() from public,anon,authenticated;
drop trigger if exists request_archive_activity_guard on public.video_requests;
create trigger request_archive_activity_guard before update of archived_at,status on public.video_requests
for each row execute function public.request_archive_activity_guard();

-- Serialize paid admission with the same request row lock. Whichever wins, a charged live job stays visible:
-- admission first => archive sees the open operation; archive first => admission is refused before provider submission.
create or replace function public.request_paid_activity_archive_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
declare archived timestamptz;
begin
  -- Existing archived projects may still receive receipts/uncertainty/settlement for work already paid.
  -- Block NEW reservations/submissions only; never prevent reconciliation of historical financial evidence.
  if tg_op='UPDATE' and new.status is not distinct from old.status then return new; end if;
  if new.status not in ('RESERVED','SUBMITTED')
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
