-- Rollback for supabase/migrations/20261224050000_vision_review_budget.sql
-- Only drops the newly introduced vision reservation RPCs and table; leaves all existing tables untouched.

drop function if exists public.pi_vision_cache_upsert(uuid,text,text,jsonb);
drop function if exists public.pi_vision_cache_get_all(uuid);
drop function if exists public.pi_vision_budget_settle_and_cache(uuid,text,numeric,text,jsonb);
drop function if exists public.pi_vision_budget_snapshot(uuid);
drop function if exists public.pi_vision_budget_reclaim_abandoned(uuid);
drop function if exists public.pi_vision_budget_mark_uncertain(uuid,text,text);
drop function if exists public.pi_vision_budget_release(uuid,text,text);
drop function if exists public.pi_vision_budget_settle(uuid,text,numeric);
drop function if exists public.pi_vision_budget_try_reserve(uuid,text,text,text,numeric,integer,numeric,numeric,integer);
drop table if exists public.pi_vision_review_cache;
drop table if exists public.pi_vision_review_reservations;
