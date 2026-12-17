# Aprobación pendiente — SOLO propuesta, no aplicar en producción

El SQL `podcast-owner-rls.sql` añade cuatro políticas RESTRICTIVE: SELECT en tres tablas históricas y ALL en Storage (lectura y escritura de prefijos privados). Se conservan las políticas permisivas existentes, grants, filas, objetos, triggers y ledger. Service role conserva BYPASSRLS; el dueño solo conserva las filas que ya podía leer. Non-owner pierde lectura directa de podcast propio y operaciones directas de Storage en esos prefijos, no de Reel/LongForm. No se modifica Premium.

Al aplicar, el operador debe verificar de forma privada que el UUID canónico coincide con INTERNAL_PRODUCTION_OWNER_USER_ID de producción y con auth.users confirmado. Suministrarlo solo durante esta transacción (`atomicvid.owner_uuid`); la política guarda una constante UUID, no consulta ese setting al leer. No se versiona un UUID inventado ni se eleva una cuenta QA. Sin UUID válido/confirmado la transacción falla completa.

**Antes:** respaldo lógico privado de las cuatro definiciones/políticas/grants, registro de conteos, RLS activo y buckets videos/podcast-editor privados; comprobar prefixes históricos y si existen otras tablas/buckets Podcast fuera del alcance. Conservar hash del respaldo; probar restauración aislada. Verificar que no haya políticas restrictivas adicionales que denieguen al dueño. No exportar contenido ni datos de clientes al issue.

**Aplicación propuesta:** únicamente este SQL y UUID aprobado mediante el aplicador oficial revisado. No colocar en supabase/migrations ni ejecutar todo el historial. No sortear detector de SQL ni reglas de aplicación. BEGIN, lock_timeout5s, statement_timeout30s; cualquiera fallo hace ROLLBACK. Nueva aplicación duplicada falla sin reemplazar políticas.

**Después:** dueño/QA/no dueño/sin sesión, SELECT a tres tablas, cuatro namespaces Storage, Reel/LongForm fuera de prefijos, integridad de filas/archivos y triggers. Signed URLs ya emitidas pueden seguir funcionando hasta caducar; no se revocan tokens ni se borra contenido. No certificar revocación inmediata de enlaces históricos.

**Rollback:** archivo `podcast-owner-rls.rollback.sql`, otra transacción autorizada que elimina SOLO las cuatro políticas nuevas. Devuelve visibilidad anterior (incluyendo historial propio no dueño); no es privacidad equivalente. Si cambian las políticas antes del rollback, revisión obligatoria. No borrar objetos o filas para restaurar.

Validación: PostgreSQL17.12 LOCAL, roles sin BYPASSRLS, dos UUIDs sintéticos. Dueño1fila por tabla y5assets propios, no dueño0filas y solo1Reel, anónimo0assets,10objetos/2filas intactos, rollback restaura1fila/5assets al no dueño. Setting manipulado por no dueño no cambia el UUID constante. Configuración ausente: error y0políticas nuevas. No prueba producción ni genera contenido.
