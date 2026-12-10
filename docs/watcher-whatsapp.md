# Vigilante de ATOMIVID · WhatsApp como canal principal (v1)

Estado: **código, pruebas y documentación listos; APAGADO**. Nada envía mensajes reales hasta que Hans complete la
lista de activación de abajo y lo autorice expresamente. Desarrollo con USD 0: Meta, GitHub y Supabase simulados en
pruebas; la migración solo se probó en un Postgres desechable local/CI.

## 1. Arquitectura (reutiliza el vigilante existente)

No es otro sistema de supervisión: es un canal de salida del mismo workflow
`.github/workflows/customer-failure-watcher.yml` (cron cada 10 min). GitHub Issues siguen siendo el registro técnico.

```
scan  (llave Supabase, sin GitHub)  → failures.json (watcher_customer_failures, sin cambios)
                                    → supply.json   (pi_supply_alerts RED; solo si WhatsApp está encendido)
alert (solo GITHUB_TOKEN)           → issues falla-cliente (igual que #425/#426) + issues alerta-vigilante
                                    → incidents.json (incidentes de esta revisión con su issue/PR)
notify (llave Supabase + secretos   → notification_deliveries: reclamo con dedupe + topes en la BD
        WhatsApp, sin GitHub)       → Cloud API oficial: POST graph.facebook.com/{version}/{phone-number-id}/messages
                                    → conciliación: sin delivered/read en el plazo → correo
                                    → fallback.json
fallback (solo GITHUB_TOKEN)        → comentario con @hanzmo16-png en el issue/PR → GitHub manda el correo
webhook  (Vercel, /api/webhooks/whatsapp) → estados firmados de Meta → notification_deliveries
```

Con `WHATSAPP_ALERTS_ENABLED` sin definir (estado actual), `notify` y `fallback` se saltan, `scan` no lee saldos y
`alert` abre los issues **exactamente como antes** (asignados y con mención → correo de GitHub).

Archivos:

| Archivo | Qué hace |
|---|---|
| `src/lib/customer-watcher/notify/config.ts` | Interruptor, topes, presupuesto, nombres de secretos |
| `src/lib/customer-watcher/notify/templates.ts` | Plantillas aprobables, validación de privacidad de parámetros |
| `src/lib/customer-watcher/notify/whatsapp.ts` | Cliente Cloud API: timeouts, reintentos, clasificación HTTP |
| `src/lib/customer-watcher/notify/store.ts` | Registro persistente (RPC Supabase) + réplica en memoria para pruebas |
| `src/lib/customer-watcher/notify/notifier.ts` | WhatsApp principal → correo de respaldo |
| `src/lib/customer-watcher/notify/sources.ts` | Fuentes de alertas (reales y stubs) |
| `src/lib/customer-watcher/notify/webhook.ts` + `src/app/api/webhooks/whatsapp/route.ts` | Confirmación de entrega |
| `supabase/migrations/20261209150000_notification_deliveries.sql` | Tabla + 4 funciones (solo service_role) |
| `supabase/migrations/verify/notification_deliveries.sql`, `scripts/qa/notification-deliveries-db.sh` | Verificación en Postgres desechable |
| `.github/workflows/watcher-whatsapp-tests.yml` | CI de todo lo anterior |

## 2. Tipos de alerta y su fuente

| Tipo | Fuente | Estado |
|---|---|---|
| Falla de cliente | issues `falla-cliente` que el vigilante abre (función `watcher_customer_failures`) | **Real** |
| Saldo crítico | `public.pi_supply_alerts` nivel `RED` (outbox del Resource Sentinel, `src/lib/supply/monitor.ts`) | **Real**, lectura de solo id/proveedor/nivel/hora. Depende de que `supply-observe.yml` llene esa tabla en Producción (no verificado con datos reales) |
| Gasto anormal | `violations` del libro de costo del Corrector 2.0 (`corrector/cost.json`, rama `corrector/state`) | **Real, parcial**: solo el corrector |
| Gasto anormal de proveedores | — | **STUB** (`providerSpendAnomalies()` devuelve `[]`, `PROVIDER_SPEND_SOURCE = "NO_SOURCE"`): no existe un detector en el repo; no se inventan datos |
| Solución propuesta | PRs **borrador** abiertos del corrector (rama `corrector/<expediente>`) | **Real** (hoy no hay ninguno: el corrector sigue apagado) |
| Incidente resuelto | issues `falla-cliente` / `alerta-vigilante` cerrados en las últimas 6 h | **Real** |

Saldo crítico y gasto anormal abren un issue `alerta-vigilante` (registro técnico) deduplicado por marcador oculto.

## 3. WhatsApp principal, correo de respaldo y supresión de duplicados

- **WhatsApp encendido** (`WHATSAPP_ALERTS_ENABLED=true`) → `alert` abre los issues **sin asignar y sin @mención**: GitHub no manda
  correo. WhatsApp avisa.
- **Correo de respaldo** (comentario con @mención en el issue/PR, una sola vez por incidente) cuando:
  el tipo no está en `WHATSAPP_ALERT_KINDS`; faltan secretos (el job `alert` no recibe secretos, así que no puede saberlo: `notify` lo detecta y manda todo a correo); se alcanzó un tope (revisión/día/mes/presupuesto);
  Meta respondió error; el resultado fue incierto (timeout); el webhook reportó `failed`; o no llegó `delivered`/`read`
  en `WHATSAPP_CONFIRM_TIMEOUT_MINUTES` (20 min por defecto); o el job `notify` falló.
- `WATCHER_GITHUB_QUIET=false` mantiene los dos canales (WhatsApp + correo de GitHub siempre). Entonces el respaldo
  solo se registra, no se vuelve a mencionar.

**Ajustes de GitHub que Hans tendría que cambiar** (para que el modo silencioso realmente no mande correo):
1. Repo Atomivid → **Watch** → **Participating and @mentions** (o *Custom* sin «Issues»). Si queda en *All activity*,
   GitHub manda correo de cada issue nuevo aunque no lo asignemos.
2. github.com/settings/notifications → **Participating, @mentions and custom** → Email activado (necesario para el
   respaldo).
3. **Actions** → «Send notifications for failed workflows only» activado (si el vigilante falla, ese correo es la
   última red).

**Contrapartida:** con el modo silencioso hay UN aviso por incidente (WhatsApp) en lugar de dos. Si Hans no ve el
WhatsApp pero Meta lo marca entregado, no llega correo. Si se quiere redundancia total, `WATCHER_GITHUB_QUIET=false`
(a costa de recibir los dos).

## 4. Deduplicación, reintentos y no duplicar mensajes

- Tabla `notification_deliveries`, **única por (incident_key, channel, kind)**. `notification_claim` inserta el
  registro (estado `sending`) **antes** de llamar a Meta, con candado consultivo por canal y los topes en la misma
  transacción. Una corrida repetida, un re-run del workflow o dos corridas a la vez no pueden reclamar el mismo envío.
- `biz_opaque_callback_data` = `idempotency_key` (`atv-…`): viaja a Meta y vuelve en el webhook, así se asocia el
  estado aunque el proceso muriera antes de guardar el id del mensaje.
- Clasificación (revisión Codex #429, F7): 2xx con id → aceptado (nunca se reintenta). **429 y límites de tasa de
  Meta** (4, 80007, 130429) → rechazados sin procesar: reintento con espera exponencial (1 s, 2 s; respeta
  `Retry-After`), máx. 3 intentos. **5xx, códigos ambiguos de Meta (1, 2, 131000, 131016), timeout, conexión cortada
  (`ECONNRESET`) o 2xx sin id → INCIERTO: no se reintenta jamás** (el cuerpo ya salió y Meta pudo aceptarlo); se
  espera la ventana de confirmación (`WHATSAPP_CONFIRM_TIMEOUT_MIN`) y, si el webhook no confirma, sale UN correo.
  **4xx** (plantilla, número, permisos) → permanente: correo de inmediato. Sin conexión (DNS/rechazo) → reintento.
- Máquina de estados con arrendamiento (F3): `claimed` (reclamo + topes, arrendamiento 120 s) → `sending`
  (`notification_begin_send`, justo antes de llamar a Meta) → `accepted`/`failed`/`uncertain` → `sent`/`delivered`/
  `read` por webhook. `notification_reap` (en cada corrida): `claimed` vencido → `failed` (no se llamó a Meta →
  correo inmediato); `sending` vencido → `uncertain` (pudo salir → correo tras la ventana). Nunca vuelve a `claimed`.
- Correo de respaldo (F2/F3): fila `email` con su `idempotency_key` y motivo, registrada (`queued`) ANTES de publicar;
  `suppressed` si GitHub ya mandó el correo al abrir el issue. `notification_email_pending` la re-entrega al job
  `fallback` en rotación (primero las nunca entregadas) durante 7 días, hasta que el job `fallback-confirm` (solo
  Supabase, sin permisos de GitHub) la marca `posted` con `notification_email_posted` (por si la corrida murió antes
  de escribir `fallback.json`). Si la BD falla justo después de llamar a Meta, no se envía otro WhatsApp en esa
  corrida y los incidentes restantes van a correo (o, si la BD sigue caída, notify falla y el job fallback usa el
  respaldo completo). El job publica con el marcador
  oculto `<!-- atv-fallback:<idempotency_key> -->` y antes busca ese marcador en el issue/PR: re-ejecutar el job, la
  re-entrega o el respaldo completo (notify caído; misma clave determinista) nunca publican dos veces. Las corridas
  del vigilante están serializadas (`concurrency: customer-failure-watcher`).

## 5. Webhook (confirmación de entrega)

Ruta `src/app/api/webhooks/whatsapp/route.ts` (Next.js en Vercel; ya hay `SUPABASE_SERVICE_ROLE_KEY` del lado del
servidor). Está en Producción desde el despliegue de #428 (`339756fd`), pero **inerte (404)** mientras no existan los secretos.
Guía de configuración en Meta y lista de variables: [`whatsapp-webhook-meta-setup.md`](whatsapp-webhook-meta-setup.md).
- `GET` verificación: `hub.mode=subscribe` y `hub.verify_token == WHATSAPP_VERIFY_TOKEN` → responde `hub.challenge`.
- `POST`: `X-Hub-Signature-256` = `sha256=` HMAC-SHA256 del cuerpo crudo con `WHATSAPP_APP_SECRET`, comparación en
  tiempo constante. Firma ausente o mala → 401 sin procesar. Solo procesa `statuses` del propio `phone_number_id`;
  ignora mensajes entrantes (no se guardan). Estados monótonos: sent < delivered < read; `failed` solo antes de
  `delivered`. **Bandeja durable (F1):** tras validar firma y número, todos los estados se guardan en
  `whatsapp_webhook_events` (idempotente por `sha256(wamid:estado)`; sin cuerpo ni teléfono) ANTES de responder 200.
  Si no se puede guardar (Supabase caído, migración ausente) responde **503** y Meta reintenta hasta 7 días; la
  reentrega es idempotente. Aplicar el estado es aparte: en línea (mejor esfuerzo) y, lo pendiente, con
  `whatsapp_inbox_replay` desde el job notify (solo eventos enlazables: los huérfanos ajenos no ocupan el lote) →
  recuperación automática tras una caída.
- Carrera webhook→mark (F4): el webhook enlaza por `biz_opaque_callback_data` aunque `mark` no haya guardado el wamid;
  sin él, el evento queda «huérfano» en la bandeja y `notification_mark` lo aplica al guardar el wamid. `mark` no
  retrocede un estado que el webhook ya avanzó. Un callback cuyo `idempotency_key` apunta a un registro ya enlazado a
  OTRO wamid (o viceversa) es **conflicto** y no cambia nada (F5).
- Falla cerrado (F6): sin `WHATSAPP_PHONE_NUMBER_ID` el POST responde 404; estados sin `metadata.phone_number_id`
  igual al configurado se descartan.
- La firma se calcula sobre los **bytes crudos** del cuerpo (`request.arrayBuffer()`), antes de cualquier `JSON.parse`.
- `src/proxy.ts` deja pasar `/api/webhooks/*` sin consultar Supabase Auth (no hay sesión; se autentican solos).
- Sin `WHATSAPP_VERIFY_TOKEN` (GET) o sin `WHATSAPP_APP_SECRET`/`WHATSAPP_PHONE_NUMBER_ID` (POST) la ruta responde 404.

## 6. Plantillas para aprobación de Meta (categoría UTILITY, idioma Spanish (MEX) `es_MX`)

Los mensajes iniciados por la empresa solo pueden usar plantillas aprobadas. Registrar en WhatsApp Manager →
Plantillas de mensajes, exactamente así (`{{n}}` = variables; ejemplos para la revisión de Meta entre paréntesis):

**`atomivid_falla_cliente`**
```
Alerta de Atomivid: un cliente tuvo una falla.
Incidente: {{1}}
Categoría: {{2}}
Trabajo: {{3}}
Registro técnico: {{4}}
Este aviso no incluye datos del cliente.
```
(ej.: INC-1a2b3c4d · Guion de documental (Long Form) · Trabajo 26919d06 · https://github.com/hanzmo16-png/Atomivid/issues/427)

**`atomivid_saldo_critico`**
```
Alerta de Atomivid: saldo crítico de un proveedor.
Incidente: {{1}}
Proveedor: {{2}}
Nivel: {{3}}
Registro técnico: {{4}}
No se recarga nada sin tu autorización.
```
(ej.: INC-5e6f7a8b · elevenlabs · Crítico (rojo) · https://github.com/hanzmo16-png/Atomivid/issues/500)

**`atomivid_gasto_anormal`**
```
Alerta de Atomivid: se detectó un gasto anormal.
Incidente: {{1}}
Origen: {{2}}
Detalle: {{3}}
Registro técnico: {{4}}
Revísalo antes de autorizar más gasto.
```
(ej.: INC-9c0d1e2f · Corrector 2.0 · Sobrecosto, gasto apagado · https://github.com/hanzmo16-png/Atomivid/issues/501)

**`atomivid_solucion_propuesta`**
```
Atomivid: hay una solución propuesta lista para revisar.
Incidente: {{1}}
Origen: {{2}}
Propuesta: {{3}}
Revisión: {{4}}
Nada se une sin tu autorización.
```
(ej.: INC-3a4b5c6d · Corrector 2.0 · PR borrador #430 · https://github.com/hanzmo16-png/Atomivid/pull/430)

**`atomivid_incidente_resuelto`**
```
Atomivid: un incidente quedó resuelto.
Incidente: {{1}}
Categoría: {{2}}
Cierre: {{3}}
Registro técnico: {{4}}
No necesitas hacer nada.
```
(ej.: INC-7e8f9a0b · Falla de cliente · Issue #427 cerrado · https://github.com/hanzmo16-png/Atomivid/issues/427)

**Privacidad** (`templateParams`): solo id del incidente, categoría, id corto (8 caracteres) del trabajo y el enlace
al issue/PR de `github.com/hanzmo16-png/Atomivid`. Se rechaza cualquier parámetro con `@`, correos, URLs ajenas,
saltos de línea, 4+ espacios, 10+ dígitos (teléfonos) o más de 60 caracteres. Nunca: nombres, correos, temas,
prompts ni guiones. Si un parámetro no pasa, ese incidente va por correo.

## 7. Configuración

**Secretos de GitHub** (Settings → Secrets and variables → Actions → Secrets) — solo los usa el job `notify`:

| Secreto | Qué es |
|---|---|
| `WHATSAPP_ACCESS_TOKEN` | Token **permanente** de un *System User* (permiso `whatsapp_business_messaging`) |
| `WHATSAPP_PHONE_NUMBER_ID` | ID del número emisor (WhatsApp Manager → API Setup), no el teléfono |
| `WHATSAPP_RECIPIENT` | Teléfono de Hans en formato internacional, solo dígitos (p. ej. `52…`). **Nunca en el código** |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | Ya existen |

**Variables de Vercel** (solo la ruta del webhook): `WHATSAPP_VERIFY_TOKEN` (cadena aleatoria que Hans elige),
`WHATSAPP_APP_SECRET` (App → Settings → Basic → App secret), `WHATSAPP_PHONE_NUMBER_ID`.

**Variables de GitHub** (Actions → Variables):

| Variable | Defecto | Límite duro | Qué hace |
|---|---|---|---|
| `WHATSAPP_ALERTS_ENABLED` | sin definir = **apagado** | — | Interruptor general (solo `true` enciende) |
| `WHATSAPP_ALERT_KINDS` | los 5 tipos | — | Lista separada por comas; los demás van por correo |
| `WHATSAPP_MAX_PER_RUN` | 5 | 20 | Tope por revisión (código) |
| `WHATSAPP_MAX_PER_DAY` | 10 | 200 | Tope diario, día de Cancún (BD) |
| `WHATSAPP_MAX_PER_MONTH` | 100 | 2000 | Tope mensual (BD) |
| `WHATSAPP_MONTHLY_BUDGET_USD` | 1.00 | 20 | Presupuesto mensual (código + BD) |
| `WHATSAPP_PRICE_PER_MESSAGE_USD` | 0.0085 | 1 | Precio usado para el presupuesto (ver §8) |
| `WHATSAPP_CONFIRM_TIMEOUT_MINUTES` | 20 | 5–240 | Plazo para `delivered`/`read` antes del correo |
| `WHATSAPP_GRAPH_VERSION` | `v23.0` | — | Versión de Graph API (verificar la vigente al activar) |
| `WATCHER_GITHUB_QUIET` | `true` cuando WhatsApp está activo | — | `false` = correo de GitHub siempre además de WhatsApp |
| `CUSTOMER_WATCHER_CORRECTOR` | sin definir | — | **Se queda sin definir** (corrector autónomo apagado) |

Un valor fuera de rango hace fallar `notify` (falla cerrado) → el job `fallback` avisa por correo.

## 8. Costos (USD 0 hasta activar)

- Actions: repo público → gratis. El webhook es una función más en el proyecto de Vercel existente (invocaciones
  esporádicas, solo cuando Meta manda estados).
- Meta cobra **por plantilla entregada**. Precio de lista para UTILITY a números +52 desde el 1-oct-2026:
  **USD 0.0085** (MXN 0.1565), según fuentes secundarias consultadas el 9-dic-2026
  (goeva.ai, xsquarehub.com, manycontacts.com). **Debe verificarse en la tarjeta oficial**
  (developers.facebook.com/docs/whatsapp/pricing) antes de activar; Meta cambia precios cada trimestre.
  Desde oct-2026 las de utilidad se cobran también dentro de la ventana de 24 h.
- Con los topes por defecto: máx. 100 mensajes/mes ≈ USD 0.85, y el presupuesto de USD 1.00/mes corta antes.
- Meta exige un método de pago en la cuenta de WhatsApp Business para enviar plantillas a números reales: eso es un
  paso con costo que requiere autorización de Hans.

## 9. Lista de activación (cada paso requiere autorización de Hans)

1. **Merge** de este PR (no activa nada: todo queda apagado). *(Autorizado por Hans el 9-dic-2026 solo con CI verde y
   sin encender nada.)*
2. **Aplicar las migraciones, en orden:** `20261209150000_notification_deliveries.sql` y luego
   `20261209170000_whatsapp_webhook_inbox.sql` (bandeja del webhook + arrendamientos; las dos son necesarias), con el workflow manual «Aplicar migración de
   Supabase» (`migration_file` = ese archivo, `respaldo_verificado=true`). Aditiva; deshacer en la cabecera del archivo.
   **Aviso:** el filtro de `scripts/apply-supabase-migration.ts` busca `update public.` línea por línea y va a
   DETENERSE en 3 líneas (los `update` dentro de `notification_mark` y `notification_webhook_status`, que solo corren
   cuando se llama a la función, no al aplicar la migración) — igual que pasó con `20261127050646`. No se maquilló el
   SQL para esquivar el filtro: aplicar requiere que Hans decida la vía (SQL Editor revisando el archivo, o una
   excepción explícita en el script).
3. **Meta** (Hans, en business.facebook.com / developers.facebook.com):
   1. Business portfolio verificado (o usar el que ya tenga).
   2. App tipo *Business* → producto **WhatsApp** → crear la cuenta de WhatsApp Business (WABA).
   3. Registrar un **número emisor** (que no esté en la app de WhatsApp) y verificarlo por SMS/llamada.
   4. **Método de pago** en la WABA (costo por mensaje — autorización económica).
   5. Registrar las **5 plantillas** de §6 (categoría Utility, Spanish (MEX)) y esperar «Aprobada».
   6. **System User** con rol admin → asignarle la app y la WABA → generar **token permanente** con
      `whatsapp_business_messaging` y `whatsapp_business_management`.
   7. Webhook: App → WhatsApp → Configuration → Callback URL `https://<dominio de producción>/api/webhooks/whatsapp`,
      Verify token = `WHATSAPP_VERIFY_TOKEN` → suscribir el campo **messages**.
4. **Vercel**: variables de §7 + despliegue a Producción (promoción con autorización).
5. **GitHub**: secretos de §7 (Hans los pega; nunca por chat) y ajustes de notificación de §3.
6. Prueba controlada: `WHATSAPP_ALERTS_ENABLED=true` con `WHATSAPP_MAX_PER_DAY=1` y `workflow_dispatch`; verificar
   el mensaje en el teléfono, la fila `delivered`/`read` y que no llegó correo; luego subir topes.

## 10. Rollback

- Inmediato: borrar la variable `WHATSAPP_ALERTS_ENABLED` (o ponerla distinta de `true`) → el vigilante vuelve al
  correo de GitHub en la siguiente revisión; nada más cambia.
- Webhook: quitar `WHATSAPP_APP_SECRET`/`WHATSAPP_VERIFY_TOKEN` en Vercel → la ruta responde 404.
- Código: revertir el commit de merge de este PR.
- BD (opcional; **no es necesario para apagar**, con el interruptor apagado las tablas quedan inertes): las dos migraciones
  son aditivas (tablas, columnas, funciones y políticas nuevas; no tocan datos de clientes ni tablas existentes). Antes de
  borrar nada, exportar las tablas `public.notification_deliveries` y `public.whatsapp_webhook_events` (son el único registro
  de qué mensajes se enviaron y se cobraron). Solo si están vacías o ya respaldadas, y en este orden, ejecutar con
  autorización de Hans: primero los `drop function if exists` y el `drop table if exists public.whatsapp_webhook_events`
  de la cabecera de `20261209170000_whatsapp_webhook_inbox.sql`, luego `alter table public.notification_deliveries drop
  column …` (cuatro columnas) y, por último, los `drop` de la cabecera de `20261209150000_notification_deliveries.sql`
  (`drop table if exists public.notification_deliveries`). No se borra con `cascade` ni se ejecuta mientras
  `WHATSAPP_ALERTS_ENABLED=true`. Para volver solo a la versión 1 de las funciones, reaplicar `20261209150000` tras
  quitar las de `20261209170000`.

## 11. Pruebas

```
node --import tsx --test src/lib/customer-watcher/notify/notify.test.ts src/lib/customer-watcher/watch.test.ts src/app/api/webhooks/whatsapp/route.test.ts
PG_BIN=$(pg_config --bindir) bash scripts/qa/notification-deliveries-db.sh /tmp/nd-db
```
Cubren: éxito, 429 (con Retry-After), 5xx incierto sin reintento, timeout (incierto, sin reintento), 400 permanente, corrida
duplicada, webhook con firma buena/mala y verificación GET, topes diario/mensual/por revisión, presupuesto USD,
interruptor apagado (cero llamadas de red), respaldo por correo, privacidad de parámetros, la regresión del
parser del #426 con el job 26919d06 del #427, y en Postgres: dedupe, topes, permisos (anon/authenticated sin
acceso) y 8 reclamos concurrentes con tope 3 → exactamente 3. Hallazgos de Codex en #429 como pruebas permanentes
`codex#429-F1` … `codex#429-F7` (notify.test.ts y route.test.ts) y, en Postgres, `verify/whatsapp_webhook_inbox.sql`
+ reentregas simultáneas del mismo evento (1 fila) y reclamos simultáneos del mismo correo (1 fila).
