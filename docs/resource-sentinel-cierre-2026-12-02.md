# Resource Sentinel — cierre del 2-dic-2026

SHA de partida en producción: `0c8a46a`. Presupuesto adicional: USD 0. No se tocaron saldos, ledger, reservas,
Premium, secretos, archivos de certificación funcional de Codex ni el corrector de Grok.

## Causa exacta de cada bloqueo y qué se hizo

| Motivo | Causa verificada | Acción en este cambio | Lo que queda |
|---|---|---|---|
| `BALANCE_STALE` | El observador (`supply-observe.yml`, `*/5`) lo ejecuta GitHub cada 4–12 h; la regla exige una lectura de API ≤ 5 min. | **Corregido (USD 0):** el observador también arranca con cada ciclo AQL (`workflow_run` de «Mystery Shopper AI», tipo `requested`). El ciclo llega a `provider-readiness` unos 60–150 s después de crearse y el observador tarda unos 25 s. Se excluyen ejecuciones de PR. | Verificar en los siguientes ciclos de producción. |
| `BALANCE_ESTIMATED` | OpenAI y Anthropic no tienen API pública de saldo. | Ninguna: es una restricción real. | Decisión del dueño (ver abajo). |
| `CROSS_PRODUCT_LEDGER_UNVERIFIED` | `ledger-coverage.ts` mantiene los seis proveedores con billetera en `gap`. El contrato de Audio **figura ya aplicado en producción** según la inspección de solo lectura de Codex (`scripts/backup/README.md`, 29-nov), pero falta verificarlo de primera mano; además OpenAI y Anthropic no tienen saldo verificable. | Migración y reversión ensayadas en PostgreSQL 16 desechable (ver abajo). | Verificación del paso 1 de `docs/resource-sentinel-autorizacion-unica.md` y decisión C. |
| `AUDIO_WHOLE_JOB_SUPPLY_UNAVAILABLE` | Error de ejecución de `paid-supply-port.ts:55` cuando `pi_reserve_audio_supply` falla o no reserva. Esa función figura instalada en producción (inspección de Codex), así que el error dependería de la política `__global__`/elevenlabs (presupuesto con fondos), no de la migración. | Contrato 18/18 PASS y reversión probada. | Paso 1 de la solicitud única (consulta de `pi_supply_policies`). |
| `FREE_CAPACITY_UNKNOWN` | Derivado de los dos anteriores (sin saldo REAL vigente y sin ledger cubierto). | Se levanta solo al resolver los anteriores. | — |
| `ADMISSION_UNVERIFIED_OR_REFUSED` | Nivel GREEN requiere saldo REAL, ledger cubierto y pronóstico HIGH (≥ 3 cobros en ≥ 3 días y ≥ 7 días de historial). | Ninguna: cambiar la regla de pronóstico es una decisión financiera. | Historial de consumo real. |
| `OBSERVATION_MISSING` | `PRODUCT_PROVIDER_IMPACT` (archivo de Codex) exige `runpod` (no se usa) y `pexels` (gratuito, sin billetera) y omite `anthropic`. | Parche entregado a Codex (`docs/proposals/product-provider-impact.patch`, PR #394). | Codex. |

## Migraciones: ensayo de aplicación y reversión (USD 0)

`PG_BIN=/usr/lib/postgresql/16/bin scripts/qa/sentinel-pending-migrations-db.sh <dir>` aplica, sobre la cadena real
del repositorio en PostgreSQL 16 desechable:
- el contrato de Audio;
- el presupuesto del cron de saldos;
- el registro de saldos.

Después las revierte. Resultado: **15/15 PASS**.
- Las tres se aplican, y el registro de saldos es idempotente.
- El ledger (`pi_paid_operations`, `pi_supply_job_reservations`, `pi_supply_policies`, `pi_capacity_snapshots`) queda intacto al aplicar y al revertir.
- Tras revertir, ningún objeto previo desaparece ni cambia. Solo quedan los objetos aditivos de Audio, que su reversión conserva a propósito (historial inmutable); Audio queda sin `EXECUTE` para reservar.

Además, `scripts/qa/audio-supply-db.sh` (contrato de Audio con datos sintéticos) da **18/18 PASS**, incluida «rollback preserves all financial history and blocks new Audio submissions».

Nuevo: `supabase/proposals/20261129190000_supply_cron_budget.rollback.sql`. La reversión anterior, «DROP TABLE», dejaba viva la función `pi_supply_cron_try_debit`.

## Respaldo restaurable: NO acreditado

No hay en el repositorio ni en Actions ningún respaldo de producción ni ensayo de restauración (`scripts/backup/README.md` lo declara bloqueado). Sin esa evidencia no se aplica ninguna migración. Desde el 2-dic, `apply-supabase-migration.yml` exige además un archivo concreto y `respaldo_verificado=true`.

## Acciones del dueño (enlace, acción y motivo)

1. **Respaldo de Supabase.** En [supabase.com/dashboard](https://supabase.com/dashboard), dentro del proyecto de producción, abrir *Database → Backups*.
   - Confirmar que hay copias diarias o PITR.
   - Restaurar una en un proyecto de prueba.
   - Anotar la fecha y la hora de la copia.

   Motivo: requisito previo de las tres migraciones (runbook `docs/proposals/resource-sentinel-cert/AUDIO_MIGRATION_RUNBOOK.md`).
2. **Verificar (no aplicar) el contrato de Audio.** Según la inspección de Codex ya está aplicado. Las consultas de solo lectura están en `docs/resource-sentinel-autorizacion-unica.md`, paso 1.
3. **OpenAI y Anthropic (saldo estimado).** Fijar un tope de gasto mensual en [platform.openai.com/settings/organization/limits](https://platform.openai.com/settings/organization/limits) y en [console.anthropic.com/settings/limits](https://console.anthropic.com/settings/limits). Después, decidir si se acepta «tope confirmado − gasto confirmado por la API de costos» como saldo verificable; eso requiere claves de administración de solo lectura de costos.

   Motivo: sin API de saldo, la regla actual nunca deja READY a ningún producto que use estos proveedores.
4. **Cron de saldos de Vercel (opcional tras este cambio).** Activarlo con `SUPPLY_CRON_ENABLED=true`.

   Motivo: con `maxDuration = 1 s` (tope USD 1/mes) probablemente no termina. Subirlo eleva el coste máximo por encima del tope aprobado. Con el disparo por ciclo AQL de este cambio deja de ser imprescindible para la certificación.
