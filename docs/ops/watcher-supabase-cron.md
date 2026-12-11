# Vigilante de fallas de clientes: disparo desde Supabase (pg_cron)

## Problema
El workflow `.github/workflows/customer-failure-watcher.yml` tiene `schedule: "*/10 * * * *"`, pero GitHub Actions no
lo respeta en este repositorio: desde el merge de #425/#426 corrió una sola vez por horario (2026-12-09 20:43
hora de Cancún, UTC-5); las demás corridas fueron manuales (`workflow_dispatch`). Una falla de un cliente podía tardar horas
en detectarse. (Mismo problema ya documentado en `20261011020000_pilot_scheduler.sql`.)

## Solución
Una función de Postgres `public.watcher_github_dispatch()` llama cada 10 minutos (pg_cron + pg_net) a
`POST /repos/hanzmo16-png/Atomivid/actions/workflows/customer-failure-watcher.yml/dispatches` con `{"ref": "claude/atomivid-mvp-setup-0079jv"}`.

- Migración: `supabase/migrations/20261210140000_watcher_github_dispatch_cron.sql` (**no se aplica sola**).
- El token de GitHub vive **solo** en Supabase Vault, secreto `github_watcher_dispatch_token`. Nunca en el repo ni en el workflow.
- El workflow **no cambia**: conserva su cron de respaldo, `workflow_dispatch` y `concurrency: customer-failure-watcher`
  con `cancel-in-progress: false` (un disparo doble espera o se reemplaza; nunca corren dos a la vez).
- Horario: minutos 5, 15, 25, 35, 45 y 55 (el cron de GitHub, cuando funciona, cae en 0, 10, 20…, así que si ambos funcionan
  hay un chequeo cada ~5 min; sigue siendo barato: el repo es público y los minutos de Actions no se cobran).
- Los avisos siguen deduplicados (tabla + id + intento + código), así que un chequeo extra no repite avisos.

## Activación (cada paso requiere el OK explícito de Hans)
1. Hans crea un token fino de GitHub (solo repo Atomivid, permiso *Actions: Read and write*, expiración corta) y lo entrega
   por formulario seguro, nunca por chat.
2. **Guardar el token en Vault** (SQL Editor de Supabase o consulta autorizada; el valor no debe quedar en historial de chat/commits):
   ```sql
   select vault.create_secret('<TOKEN>', 'github_watcher_dispatch_token', 'Dispara customer-failure-watcher.yml (Actions: write, solo Atomivid)');
   -- para rotarlo después:
   -- select vault.update_secret((select id from vault.secrets where name = 'github_watcher_dispatch_token'), '<TOKEN_NUEVO>');
   ```
3. **Aplicar la migración** `20261210140000_watcher_github_dispatch_cron.sql` en producción, con respaldo verificado
   (workflow `apply-supabase-migration.yml`, `migration_file` = ese archivo, `respaldo_verificado=true`, o a mano revisándola).
   La migración no contiene SQL destructivo, así que el escáner del script no la frena.
4. Verificar (solo lectura, 10-15 min después):
   ```sql
   -- el trabajo existe y está activo
   select jobid, jobname, schedule, active from cron.job where jobname = 'watcher-github-dispatch';
   -- últimas ejecuciones del cron (status = succeeded)
   select start_time, status, return_message from cron.job_run_details
    where jobid = (select jobid from cron.job where jobname = 'watcher-github-dispatch') order by start_time desc limit 6;
   -- respuesta de GitHub: debe ser status_code 204 (401/403 = token malo/expirado/sin permiso; 404 = repo o workflow mal)
   select id, status_code, created from net._http_response order by created desc limit 6;
   ```
   Y en GitHub → Actions → «Vigilante de fallas de clientes»: corridas con evento `workflow_dispatch` cada ~10 min.

## Deshacer
```sql
select cron.unschedule('watcher-github-dispatch');
drop function if exists public.watcher_github_dispatch();
-- opcional: delete from vault.secrets where name = 'github_watcher_dispatch_token';
```
Además, revocar el token fino en GitHub (Settings → Developer settings → Personal access tokens).

## Riesgos y notas
- **El token vence**: al expirar, GitHub responde 401 y el disparo de Supabase deja de funcionar (el cron de respaldo de GitHub sigue,
  con sus retrasos). El fallo se ve en `net._http_response`. Rotar con `vault.update_secret`.
- **Alcance del token**: *Actions: write* permite disparar cualquier workflow con `workflow_dispatch` de este repo (no ve secretos
  ni modifica código). Por eso se limita a un solo repo y se guarda en Vault, y la función no es invocable por la API pública.
- **Rama fija**: la función dispara `claude/atomivid-mvp-setup-0079jv` (la rama por defecto y la que exige `scan`). Si la rama por defecto
  cambia, hay que actualizar la migración/función.
- Si falta el secreto, la función lanza error y queda como `failed` en `cron.job_run_details` (no falla en silencio).
- El resultado de pg_net (`net._http_response`) se conserva unas horas; no guarda el token.
- Este mecanismo solo *arranca* el workflow; los interruptores (`CUSTOMER_WATCHER_ENABLED`, `WHATSAPP_ALERTS_ENABLED`…) siguen mandando.
