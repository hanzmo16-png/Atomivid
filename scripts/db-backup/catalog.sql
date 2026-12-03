-- Resumen de catálogo comparable entre producción y la restauración (mismo alcance que el volcado). Sin datos.
select 'functions='||count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('public','auth','storage','supabase_migrations');
select 'triggers='||count(*) from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace where not t.tgisinternal and n.nspname in ('public','auth','storage','supabase_migrations');
select 'policies='||count(*) from pg_policies where schemaname in ('public','auth','storage','supabase_migrations');
select 'rls_tables='||count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where c.relkind='r' and c.relrowsecurity and n.nspname in ('public','auth','storage','supabase_migrations');
select 'table_grants='||count(*) from information_schema.role_table_grants where table_schema in ('public','auth','storage','supabase_migrations');
select 'function_grants='||count(*) from information_schema.role_routine_grants where routine_schema in ('public','auth','storage','supabase_migrations');
select 'financial_functions='||string_agg(p.proname, ',' order by p.proname) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in ('pi_supply_spend','pi_supply_state','pi_submit_with_supply','pi_reserve_job_supply','pi_reserve_audio_supply','pi_studio_call_counts','podcast_studio_operations_cap');
