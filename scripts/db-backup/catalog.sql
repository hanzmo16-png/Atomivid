-- Resumen de catálogo comparable entre producción y la restauración (mismo alcance que el volcado). Sin datos.
-- Los privilegios se cuentan desde las ACL del catálogo (aclexplode), no desde information_schema, que solo muestra lo
-- visible para el rol de la sesión (en producción no es superusuario: daba 1455 frente a 1896 en la copia). Una ACL nula
-- se cuenta como acldefault (el propietario con todo), igual que una explícita equivalente.
select 'functions='||count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in (__SCHEMAS__);
select 'triggers='||count(*) from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace where not t.tgisinternal and n.nspname in (__SCHEMAS__);
select 'policies='||count(*) from pg_policies where schemaname in (__SCHEMAS__);
select 'rls_tables='||count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where c.relkind in ('r','p') and c.relrowsecurity and n.nspname in (__SCHEMAS__);
select 'relation_acl_entries='||count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace, aclexplode(coalesce(c.relacl, acldefault(case when c.relkind='S' then 's' else 'r' end::"char", c.relowner))) a where n.nspname in (__SCHEMAS__);
select 'function_acl_entries='||count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where n.nspname in (__SCHEMAS__);
select 'financial_functions='||string_agg(p.proname, ',' order by p.proname) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in ('pi_supply_spend','pi_supply_state','pi_submit_with_supply','pi_reserve_job_supply','pi_reserve_audio_supply','pi_studio_call_counts','podcast_studio_operations_cap');
