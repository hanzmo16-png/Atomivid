# Respaldo de la base de datos de producción (USD 0)

Workflow `db-backup-verify` → `scripts/db-backup/backup-verify.sh`. Respalda la **base de datos**, no el código.
Producción solo se lee: transacción READ ONLY explícita y escritura de prueba rechazada. No ejecutarlo a la vez que
una migración: `pg_dump` mantiene bloqueos ACCESS SHARE mientras dura.

## Dónde está y cómo se restaura

- Bucket **privado** `db-backups` de Supabase Storage (mismo proyecto), carpeta `production/<fecha UTC>/`. Contiene
  `part-000…` (volcado `pg_dump -Fc` cifrado y troceado en 45 MiB) y `report.txt.enc` (recuentos por tabla,
  diferencias y objetos fuera del volcado, cifrado).
- Hace falta:
  - acceso a Storage (panel de Supabase o clave service role) para descargar las partes;
  - la **contraseña de la base de datos vigente en la fecha del respaldo**. Si se rota la contraseña, los respaldos
    anteriores solo se descifran con la antigua: guárdala junto con la nueva.
- Restaurar **siempre** en un clúster o proyecto aislado, nunca sobre producción:
  ```bash
  cat part-* > backup.enc   # en orden: part-000, part-001…
  openssl enc -d -aes-256-cbc -md sha256 -pbkdf2 -iter 200000 -in backup.enc -out backup.dump   # pide la contraseña
  pg_restore --list backup.dump > /dev/null                      # comprobación
  # En el clúster aislado, crear antes los roles de producción (anon, authenticated, service_role, supabase_*…) y las
  # extensiones (pgcrypto, uuid-ossp…). Después:
  pg_restore -d <base_aislada> backup.dump
  ```
- Si el destino es otro proyecto Supabase, `auth` y `storage` ya existen allí: restaurar solo `public`, `pi_internal`,
  `podcast_editor` y `supabase_migrations` con `-n`, y los datos de `auth` con `--data-only -n auth`, tras revisarlo.

## Qué verifica cada ejecución

- **Integridad:** sha256 del cifrado (subido = descargado) y del volcado (antes del cifrado = después del descifrado).
- **Restauración:** desde lo DESCARGADO, en un PostgreSQL 17 desechable. Cualquier error que no sea
  `schema "public" already exists` cuenta como fallo.
- **Equivalencia:**
  - recuento por tabla dentro de [antes, después] del volcado;
  - esquema con privilegios idéntico (los dos lados analizados por el mismo servidor);
  - privilegios efectivos por relación;
  - catálogo: funciones, disparadores, políticas, RLS y ACL;
  - `last_value` de las secuencias legibles.

## Qué NO cubre

- **Pérdida del proyecto:** si el proyecto se borra, se pausa o cae su región, el respaldo cae con él, porque vive en el
  mismo proyecto. Sirve para revertir una migración o un error de datos.
- **Fuera del volcado lógico:** los archivos de Storage (solo se respaldan sus metadatos), los trabajos de `pg_cron`
  (`pilot-scheduler-tick`), las publicaciones de realtime, las políticas de `realtime`, la pertenencia a roles y los
  ajustes por rol. Se listan en el informe cifrado para recrearlos a mano.
- **Clave de servicio filtrada:** quien tenga la clave service role puede borrar los respaldos.
- **Lo escrito entre el respaldo y una restauración.**
- Cada ejecución sube un respaldo completo (~2 MB hoy) y no hay retención automática.
