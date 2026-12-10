-- Vigilante de fallas de clientes: disparo confiable cada 10 min desde la base de datos (pg_cron + pg_net).
-- POR QUÉ: el `schedule: */10` de GitHub Actions se retrasa o se salta en este repositorio (desde el merge de #425/#426
-- corrió solo 1 vez sola). La base ya usa el mismo patrón en producción (20261011020000_pilot_scheduler.sql).
-- QUÉ HACE: cada 10 min llama a la API de GitHub `workflow_dispatch` de customer-failure-watcher.yml en la rama por defecto.
-- El workflow no cambia: sigue teniendo su cron de respaldo, `workflow_dispatch` y un grupo de concurrencia
-- (`customer-failure-watcher`, sin cancelar el que ya corre), así que un disparo doble no corre dos veces a la vez.
-- SECRETO: el token de GitHub NUNCA está en este archivo. Se lee de Supabase Vault (secreto `github_watcher_dispatch_token`),
-- que Hans guarda aparte (ver docs/ops/watcher-supabase-cron.md). Si el secreto falta, la función falla de forma visible
-- en cron.job_run_details (no en silencio) y no llama a nadie.
-- ORDEN SEGURO: guardar primero el secreto en Vault y DESPUÉS aplicar esta migración.
-- No toca tablas del producto, solo crea una función y un trabajo de cron. Sin modelo, USD 0.
--
-- DESHACER (no forma parte de la migración; ejecutar a mano si hace falta):
--   select cron.unschedule('watcher-github-dispatch');
--   drop function if exists public.watcher_github_dispatch();
--   -- (opcional) borrar el secreto: delete from vault.secrets where name = 'github_watcher_dispatch_token';
set local lock_timeout = '3s';

-- Las bases desechables de CI/local no traen pg_cron/pg_net/Vault: ahí la migración crea solo la función (inofensiva, el cuerpo
-- se valida al ejecutarse) y avisa que no programó nada. En Producción las tres extensiones ya están instaladas.
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_net') then
    create extension if not exists pg_net with schema extensions;
  end if;
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron;
  end if;
end $$;

create or replace function public.watcher_github_dispatch() returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  -- Constantes del disparo. La rama por defecto debe coincidir con la que exige `scan` en el workflow.
  v_url constant text := 'https://api.github.com/repos/hanzmo16-png/Atomivid/actions/workflows/customer-failure-watcher.yml/dispatches';
  v_ref constant text := 'claude/atomivid-mvp-setup-0079jv';
  v_token text;
  v_request_id bigint;
begin
  select ds.decrypted_secret into v_token
    from vault.decrypted_secrets ds
   where ds.name = 'github_watcher_dispatch_token'
   limit 1;
  if v_token is null or length(btrim(v_token)) = 0 then
    -- visible en cron.job_run_details (status = 'failed'); no se llama a GitHub sin token
    raise exception 'watcher_github_dispatch: falta el secreto github_watcher_dispatch_token en Vault';
  end if;
  select net.http_post(
    url := v_url,
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || btrim(v_token),
      'Accept', 'application/vnd.github+json',
      'X-GitHub-Api-Version', '2022-11-28',
      'User-Agent', 'atomivid-supabase-cron',
      'Content-Type', 'application/json'
    ),
    body := jsonb_build_object('ref', v_ref),
    timeout_milliseconds := 15000
  ) into v_request_id;
  return v_request_id; -- GitHub responde 204 sin cuerpo; el código queda en net._http_response (unas 6 h)
end $$;

-- Solo el dueño (postgres, que corre pg_cron) la ejecuta: si se pudiera llamar por la API pública, cualquiera
-- podría disparar workflows con el token del proyecto.
revoke all on function public.watcher_github_dispatch() from public, anon, authenticated, service_role;

-- Idempotente: si ya existe un trabajo con ese nombre se retira y se vuelve a crear.
-- Minutos 5, 15, 25, 35, 45 y 55: desfasado del cron de respaldo de GitHub (minutos 0, 10, 20...) para no chocar.
do $$
begin
  if to_regclass('cron.job') is null then
    raise notice 'watcher-github-dispatch: pg_cron no está disponible en esta base; no se programó nada';
    return;
  end if;
  if exists (select 1 from cron.job where jobname = 'watcher-github-dispatch') then
    perform cron.unschedule('watcher-github-dispatch');
  end if;
  perform cron.schedule('watcher-github-dispatch', '5-55/10 * * * *', 'select public.watcher_github_dispatch()');
end $$;
