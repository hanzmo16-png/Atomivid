# Runbook B — contrato de reserva de Audio (t1023u)

Condiciones de Hans: respaldo restaurable verificado, conciliación
financiera antes/después, pruebas PostgreSQL aprobadas, revisión
independiente (Codex), procedimiento de reversión escrito. Todo debe
constar en `/workspace/breakthrough21/STATE.md` **antes** de aplicar
una sola vez. El ledger y las reservas existentes se conservan íntegros.

**Estado actual: no aplicado.** El SQL sigue en
`supabase/migrations/20261127050646_audio_supply_authorization_contract.sql`
(PREPARED ONLY).

## 1. Respaldo restaurable (pendiente de evidencia)

- Tomar un backup lógico (o snapshot del proyecto Supabase de producción)
  que incluya al menos `pi_paid_operations`, `pi_supply_job_reservations`,
  `pi_supply_policies`, `pi_capacity_snapshots`, `pi_audio_*` si existieran.
- Conservar el identificador, la hora (Cancún / UTC-5), el tamaño y un
  ensayo de restauración en un proyecto o rama de no producción (o un
  restore verify del propio proveedor).
- No se aplica el SQL hasta que ese ensayo quede anotado en STATE.md.

## 2. Conciliación financiera antes/después

- Antes: contar filas y sumas no sensibles (conteo por `status` de
  operaciones y reservas abiertas; no exportar la cola cruda ni dumps
  de importes a un canal público). Guardar el recuento en STATE.md.
- Después: repetir los mismos recuentos. Deben coincidir las filas
  existentes; solo pueden aparecer objetos nuevos del contrato (funciones
  / tabla `pi_audio_supply_authorizations`) en cero filas de negocio.
- Cualquier divergencia: no continuar, ejecutar reversión.

## 3. Pruebas PostgreSQL

- Correr las pruebas aisladas del contrato (y las de supply/paid-calls
  existentes) contra una base de prueba, no contra producción, antes de
  aplicar. Anotar el comando y el resultado en STATE.md.

## 4. Revisión independiente

- El PR que *use* el sobre, y el SHA del SQL a aplicar, deben tener
  Codex sin hallazgos, CI verde, 0 hilos, merge rule habitual. No `--admin`.

## 5. Reversión (escrita)

El archivo de migración crea `pi_internal.reserve_supply_envelope`,
`pi_audio_supply_authorizations` y envuelve `pi_reserve_job_supply`.
La reversión debe:

1. Dejar de llamar al sobre en el código (revertir el despliegue de
   aplicación al SHA anterior).
2. Restaurar `pi_reserve_job_supply` a la definición previa al wrapping,
   sin borrar ni actualizar filas de `pi_paid_operations` ni
   `pi_supply_job_reservations`.
3. Si hace falta, `DROP` solo de los objetos nuevos del contrato, nunca
   de las tablas del ledger existente.
4. Si algo no es limpio: restaurar el backup verificado en el paso 1.

El SQL exacto de reversión se escribirá contra el texto final del SHA
autorizado, en un archivo junto a la migración, antes de aplicar.

## 6. Lo que no se hace

No se reinicia el ledger. No se borran reservas. No se generan contenidos
pagados. No se toca Premium ni secretos. El corrector sigue en HOLD.
