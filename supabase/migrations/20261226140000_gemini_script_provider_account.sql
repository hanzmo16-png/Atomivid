-- Register the independent «gemini» script provider account in pi_provider_accounts (LOCAL ONLY — NOT executed in production).
-- Allows pi_capacity_snapshots / pi_paid_operations supply tooling to track Gemini script spend and balance snapshots
-- independently from Anthropic and Veo. Stores ONLY the secret NAME (GEMINI_API_KEY); never credentials or invented balances.
-- Rollback: delete from public.pi_provider_accounts where provider = 'gemini' and not exists (select 1 from public.pi_paid_operations where provider = 'gemini');
insert into public.pi_provider_accounts(provider, production_account_label, plan, secret_reference_name, status, balance_source)
values ('gemini', 'ATOMIVID Google AI Studio (Gemini-first scripts)', 'unverified', 'GEMINI_API_KEY', 'unknown', 'manual')
on conflict (provider) do nothing;
