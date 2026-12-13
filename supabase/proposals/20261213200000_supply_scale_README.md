# Escala 2026-12-13 — fusible diario, cuenta exenta, cuota por plan, cola de concurrencia

Aprobado por Hans el 2026-12-13 17:01 (Cancún): «Sí, todo el plan completo». **Nada de esto está aplicado en producción.**

## Archivos (aplicación MANUAL, uno por uno, en el SQL editor de Supabase)

| Orden | Archivo | Qué hace | Deshacer |
|---|---|---|---|
| 1 | `20261213200000_supply_scale_fuse_owner.sql` | tabla `pi_quota_exempt_users` (semilla: Hans), columnas `fuse_daily_usd`/`fuse_daily_calls` (NULL = sin cambio), `pi_supply_daily_refusal` como única regla diaria en core/envelope/disparador, retención 4 h → 30 min, RED solo sin saldo o proveedor caído | `…200000….rollback.sql` (cuerpos de producción byte a byte; md5 en el archivo) |
| 2 | `20261213200100_podcast_plan_quota.sql` | columnas `billable_minutes`/`quota_limit_minutes`, disparador `podcast_studio_quota` (cuota mensual por cliente, atómica), `podcast_studio_minutes_used` | `…200100….rollback.sql` |
| 3 | desplegar el código de este PR | | revertir el despliegue (el código funciona con y sin las migraciones) |
| 4 | `20261213200200_supply_fuse_values.sql` | **activa** los fusibles con los valores propuestos (decisión de Hans) | `…200200….rollback.sql` (fusibles a NULL) |

Rollback en orden inverso: 4 → (código) → 2 → 1. El 1 no se puede deshacer mientras exista el 2.

No van en `supabase/migrations` porque los cuerpos contienen `update public.…` y el flujo
`apply-supabase-migration.yml` los detiene a propósito (misma convención que las otras propuestas).

## Prueba local (USD 0)

`bash scripts/qa/supply-scale-db.sh` — Postgres desechable con las migraciones + propuestas en producción; 41 comprobaciones,
incluidos los rollbacks (md5 = producción) y la re-ejecución.

## Variables de entorno nuevas (todas opcionales)

| Variable | Predeterminado | Uso |
|---|---|---|
| `PODCAST_QUOTA_MINUTES_STARTER` / `_PRO` / `_BUSINESS` | 30 / 120 / 400 | minutos de podcast del estudio al mes por plan (PROVISIONAL) |
| `PODCAST_QUOTA_MINUTES_NO_PLAN` | 0 | sin suscripción activa |
| `PODCAST_QUOTA_MINUTES_QA` | 60 | piloto QA del estudio sin plan |
| `SUPPLY_CONCURRENCY_WAIT_MS` | 30000 | espera de turno en llamadas de la app (Vercel); 0 = como antes |
| `PODCAST_STUDIO_CONCURRENCY_WAIT_MS` | 1200000 | espera de turno del worker del estudio (GitHub Actions) |
| `SUPPLY_LAUNCH_BALANCE_MARGIN_PCT` | 0 | margen de saldo exigido al lanzar (recomendado 20) |
| `SUPPLY_ALERT_MIN_FREE_USD` | 15 | alerta de saldo libre bajo |
| `SUPPLY_ALERT_MANUAL_MAX_DAYS` | 7 | alerta de saldo manual vencido |
