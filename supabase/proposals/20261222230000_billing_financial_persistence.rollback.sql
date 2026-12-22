-- Reversión exacta de supabase/migrations/20261222230000_billing_financial_persistence.sql
-- No altera ni elimina public.subscriptions ni ninguna tabla preexistente.

begin;
set local lock_timeout = '3s';

drop function if exists public.billing_webhook_complete_event(text, uuid, text, text);
drop function if exists public.billing_webhook_apply_subscription(text, uuid, uuid, text, text, text, text, timestamptz, boolean);
drop function if exists public.billing_webhook_claim_event(text, text, integer);

drop function if exists public.billing_checkout_transition(uuid, uuid, uuid, bigint, text, text, text);
drop function if exists public.billing_checkout_record_session(uuid, uuid, uuid, bigint, text, text, text);
drop function if exists public.billing_checkout_extend_lease(uuid, uuid, uuid, bigint, integer, text);
drop function if exists public.billing_checkout_begin(uuid, text, text, integer);

drop table if exists public.stripe_webhook_events;
drop table if exists public.billing_checkout_attempts;
commit;
