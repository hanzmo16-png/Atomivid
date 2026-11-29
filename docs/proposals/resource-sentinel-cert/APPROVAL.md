# Textos exactos que requieren autorización de Hans

Ninguno de estos cambios se aplica en este PR. El código y las pruebas
aisladas sí avanzan; la migración, las cifras de presupuesto declarado y el
encendido del cron quedan en espera de una autorización que nombre el cambio
exacto.

---

## A. Registrar y encender el cron de observación de 5 minutos

Hoy `vercel.json` no incluye `/api/cron/supply`. El test
`src/lib/orchestrator/readiness.test.ts` (Hans t992u) exige que `crons`
contenga únicamente el tick AQL. Este PR no modifica ese test ni registra
el segundo cron.

**Qué cambiaría, si se autoriza, en un PR posterior:**

1. En `vercel.json`, añadir exactamente:
   `{ "path": "/api/cron/supply", "schedule": "*/5 * * * *" }`
   junto al cron AQL ya existente (ninguna otra clave, path o schedule).
2. Actualizar `vercelConfigProblems` / la prueba «crons may only hold the
   AQL tick» para aceptar esa segunda entrada y solo esa (el test ya enumera
   hoy `[AQL_CRON, { path: "/api/cron/supply", schedule: "*/5 * * * *" }]`
   como caso prohibido).
3. Variable de entorno de producción `SUPPLY_CRON_ENABLED=true` en el
   proyecto Vercel `prj_d2APVqG7KqQ7ZqZbUVaF50UUwOZQ`. No se toca
   `CRON_SECRET`. No se toca `SUPPLY_RESUME_ENABLED` (sigue en false: este
   cron no reanuda la cola ni genera). Tras acreditar el cadence, un PR
   de seguimiento elimina el `schedule:` de
   `.github/workflows/supply-observe.yml` para no dejar dos planificadores vivos.

**Costo (docs/proposals/supply-cron/COST.md, precios Vercel Fluid Pro
consultados el 29-nov-2026, mismas tarifas que el 28-nov en AQL):**

Esta variante usa `maxDuration = 1` s (literal) para que el **peor caso
quede ≤ USD 1/mes**, sin anclar la región y sin tocar `vercel.json` ni la
invariante t992u hasta que se autorice el registro del cron.

- Esperado con interruptor encendido: **≈ 0,12 USD/mes** (1 s pared, 200 ms CPU, 2 GB, iad1, 8.928 inv.).
- Conservador: **≈ 0,16 USD/mes**.
- Peor caso absoluto (1 s al 100 % CPU, 4 GB, gru1): **≈ 0,73 USD/mes**.

El peor caso cabe bajo USD 1. Con 2 s en gru1/4 GB sería ≈ 1,47 USD y no se
propone. El tope de 1 s puede cortar un tick en arranque en frío o si las
cinco lecturas en serie tardan más de un segundo; el siguiente ciclo a los
5 minutos reintenta.

**Texto para autorizar:**

> Autorizo ampliar la excepción t992u de `vercel.json` para registrar, además
> del tick AQL, exactamente `{ "path": "/api/cron/supply", "schedule": "*/5 * * * *" }`,
> y a actualizar de forma acotada `src/lib/orchestrator/readiness.test.ts`
> (`vercelConfigProblems`) para aceptar solo esa segunda entrada. Autorizo
> `maxDuration = 1` segundo en `/api/cron/supply` (peor caso ≈ 0,73 USD/mes
> en gru1, 4 GB, 100 % CPU; esperado ≈ 0,12 USD/mes). Autorizo encender
> `SUPPLY_CRON_ENABLED=true` en producción (proyecto Atomivid /
> prj_d2APVqG7KqQ7ZqZbUVaF50UUwOZQ) para observar saldos cada 5 minutos vía
> `/api/cron/supply`. Entiendo que un tick puede cortarse si el arranque en
> frío o las cinco lecturas en serie superan 1 s, y que el siguiente ciclo
> reintenta. No se enciende `SUPPLY_RESUME_ENABLED`. Después de acreditar el
> cadence, se eliminará el `schedule:` de GitHub `supply-observe.yml`.

---

## B. Migración productiva del contrato de reserva de Audio

**Archivo:** `supabase/migrations/20261127050646_audio_supply_authorization_contract.sql`
(ya está en el repositorio, marcado «PREPARED ONLY. Requires explicit approval
before any production application»). No se aplica en este PR.

**Qué hace (resumen, no es el SQL completo):** crea
`pi_internal.reserve_supply_envelope` y
`pi_audio_supply_authorizations`, y envuelve `pi_reserve_job_supply` (video)
en el mismo sobre. Permite reservar un trabajo de Audio (documento de Storage,
no `video_requests`) en el ledger PI sin inventar una fila de video. Es el
contrato que hoy bloquea el TTS real no cacheado
(`AUDIO_WHOLE_JOB_RESERVATION_UNAVAILABLE`).

**Costo de aplicación:** sin cargo de Vercel/GitHub; es un DDL en el proyecto
Supabase existente. No reinicia el ledger, no borra reservas, no cambia
saldos. Sí cambia el comportamiento futuro de las reservas de Audio/Video
cuando el código llame al sobre.

**Riesgo:** si el SQL o el código de llamada tienen un defecto, una reserva
de Audio podría rechazarse o (peor) admitirse mal. Por eso permanece
preparado y no aplicado. Después de aplicarlo hace falta un despliegue de
código que *use* el sobre y pruebas aisladas + revalidación, no solo el SQL.

**Texto para autorizar:**

> Autorizo aplicar en producción, una sola vez, el archivo
> `supabase/migrations/20261127050646_audio_supply_authorization_contract.sql`
> tal como está en el SHA que se indique en el momento de aplicarlo. Entiendo
> que crea el sobre de reserva `pi_internal.reserve_supply_envelope` y la
> tabla `pi_audio_supply_authorizations`, y que envuelve `pi_reserve_job_supply`.
> No autorizo reiniciar el ledger ni borrar reservas existentes. Tras la
> aplicación, el código que use el sobre se desplegará solo cuando pase CI,
> revisión de Codex sin hallazgos y el merge rule habitual.

---

## C. Presupuestos prepagados declarados (OpenAI y Anthropic)

Ni OpenAI ni Anthropic ofrecen una API simple de saldo. El camino conservador
es: presupuesto prepagado declarado por el propietario, menos el consumo del
ledger, marcado como `manual_entry` / `ESTIMATED`. Nunca se marca GREEN ni
REAL sin evidencia. Este PR no inventa ni escribe esas cifras.

Hace falta que Hans declare, por proveedor, un monto en USD (o «no hay
presupuesto prepagado; dejar en GAP»). Mientras no haya cifra, el Sentinel
conserva `OBSERVATION_MISSING` / `BALANCE_ESTIMATED` / capacidad libre
desconocida para esos proveedores, y no se admite generación contra un saldo
inventado.

**Texto para autorizar (completar las cifras):**

> Declaro el presupuesto prepagado vigente, ya pagado y no una estimación, de:
> - OpenAI: ______ USD (fecha de la cifra: ______, fuente: ______)
> - Anthropic: ______ USD (fecha de la cifra: ______, fuente: ______)
> Autorizo que Resource Sentinel use estas cifras como observación
> `manual_entry`, calculando capacidad libre = declarado − consumo del ledger
> − compromisos − reservas, marcada ESTIMATED, nunca GREEN/REAL por este
> solo hecho. Si una cifra queda en blanco, ese proveedor permanece sin
> evidencia de saldo.

---

## Lo que este PR sí hace, sin estas autorizaciones

- Deja lista la ruta `/api/cron/supply` con interruptor apagado
  (`SUPPLY_CRON_ENABLED` no se crea ni se pone en true). No registra el
  cron en `vercel.json` (la invariante t992u lo impide hasta autorización).
- Baja `maxDuration` de 15 s a 1 s (peor caso ≤ USD 1/mes). En #374 el valor sigue en 15 hasta que se autorice esta variante.
- Documenta el costo y deja el `schedule:` de GitHub como observador único
  mientras el interruptor esté apagado.
- Publica el registro de cobertura de los seis proveedores (hoy los seis
  siguen en `gap`; no se quita a ninguno de `uncoveredProviders`).
- No aplica SQL, no escribe saldos, no reanuda la cola, no genera, no toca
  secretos ni el ledger existente.
