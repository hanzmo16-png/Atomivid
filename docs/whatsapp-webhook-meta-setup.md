# Webhook de WhatsApp de Atomivid: URL, variables y pasos en Meta

Estado verificado el 9-dic-2026 (10:30 a. m. Cancún). Nada de esto se activa solo: cada paso con ⚠️ necesita la
autorización de Hans. Los secretos los pega Hans; **nunca** se escriben en el chat ni en el repo.

## 1. URL de devolución de llamada (Callback URL)

`https://atomicvid.app/api/webhooks/whatsapp`

- Es el dominio propio del proyecto Vercel `atomivid`. Hoy apunta al despliegue `dpl_67nWerixSXEm6GB2ZXDCxZcjxxeW`
  (commit `339756fd`, #428), que **ya contiene la ruta**.
- `atomivid.vercel.app` también apunta ahí y hoy respondió sin pantalla de SSO, pero el proyecto tiene Vercel
  Authentication (SSO) activa para todo excepto dominios propios (`all_except_custom_domains`), así que los despliegues
  de vista previa sí están protegidos. Para Meta se usa **atomicvid.app** (dominio propio, fuera de esa protección).
- Qué responde hoy (GET sin parámetros, inofensivo): `404` con cuerpo `not found`, `text/plain` y `cache-control:
  no-store`. Eso significa «ruta presente pero inerte porque faltan `WHATSAPP_VERIFY_TOKEN` y `WHATSAPP_APP_SECRET`».
  Un POST sin firma también da `404`.
- **Meta mostrará «Verify and save» con éxito solo después de** definir las variables en Vercel (producción) y volver
  a desplegar: las variables nuevas **no** llegan a un despliegue ya existente.

## 2. Variables

**Vercel (producción), solo para el webhook** ⚠️ (cambio de entorno + nuevo despliegue):

| Variable | Valor |
|---|---|
| `WHATSAPP_VERIFY_TOKEN` | Frase larga y aleatoria que **Hans inventa** (p. ej. 4 palabras sueltas unidas con guiones, 24+ caracteres, sin espacios al inicio ni al final). Se escribe igual en Vercel y en Meta. Nadie más la genera ni la ve. |
| `WHATSAPP_APP_SECRET` | App secret de «Atomicvid Vigilante» (Meta → Configuración de la app → Básica) |
| `WHATSAPP_PHONE_NUMBER_ID` | ID del número emisor (Meta → WhatsApp → Configuración de la API) |

La ruta también necesita `NEXT_PUBLIC_SUPABASE_URL` y `SUPABASE_SERVICE_ROLE_KEY` de Vercel. El resto del producto ya
las usa en producción, así que deben existir; no pude enumerar todas las variables del proyecto por la herramienta
(devuelve una lista parcial), por eso no lo doy por verificado. Para verificar la conexión de Meta **no hacen falta**:
el GET no toca la base.

**GitHub (Settings → Secrets and variables → Actions)** ⚠️, solo para el job `notify`:
- Secretos: `WHATSAPP_ACCESS_TOKEN` (token permanente, ver §4), `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_RECIPIENT`
  (teléfono de Hans, solo dígitos con 52).
- Variables: `WHATSAPP_ALERTS_ENABLED=true` **al final** (sin definir = apagado) y, si quiere, los topes de
  `docs/watcher-whatsapp.md` §7.

**Migraciones** ⚠️: `20261209150000_notification_deliveries.sql` y `20261209170000_whatsapp_webhook_inbox.sql`
**todavía no están aplicadas** (en ese orden). Sin ellas la verificación de Meta funciona, pero los estados
`sent/delivered/read/failed` no se pueden guardar: la ruta responde `503` y Meta los reintenta (hasta 7 días), y el
vigilante no puede reclamar envíos. Hay que aplicarla antes de encender `WHATSAPP_ALERTS_ENABLED`.

## 3. Orden recomendado

1. ⚠️ Hans autoriza el cambio de entorno + redespliegue de producción.
2. Vercel: crear las 3 variables (producción) y redesplegar producción (sin cambiar de commit).
3. Comprobar el GET de verificación (lo hacemos nosotros con un token de prueba local, nunca el real).
4. Meta: Callback URL + Verify token → **Verify and save** → suscribir el campo `messages`.
5. ⚠️ Aplicar la migración (SQL Editor revisando el archivo; ver aviso en `docs/watcher-whatsapp.md` §9 paso 2).
6. Meta: registrar las 5 plantillas y esperar «Aprobada».
7. Token permanente (System User) → secretos en GitHub (Hans los pega).
8. Prueba controlada con `WHATSAPP_MAX_PER_DAY=1` y luego `WHATSAPP_ALERTS_ENABLED=true`.

## 4. Pasos en Meta (los nombres exactos pueden variar un poco según la versión del panel)

Regla para copiar secretos: **abre primero el formulario de destino** (Vercel o GitHub) con el nombre ya escrito, y
copia el secreto de Meta al final, justo antes de pegarlo. Copiar un enlace entre medio borra el portapapeles.

### 4.1 Guardar el webhook (paso 4 del orden)

1. Entra a developers.facebook.com → **Mis apps** → toca **Atomicvid Vigilante**.
2. En el menú de la izquierda toca **WhatsApp** → **Configuración** (Configuration).
   - Si tu app usa el caso de uso «Conectar con clientes por WhatsApp»: menú izquierdo **Casos de uso** → **Personalizar** → **Configuración**.
3. Busca el recuadro **Webhook** y toca **Editar**.
4. En **URL de devolución de llamada** (Callback URL) escribe: `https://atomicvid.app/api/webhooks/whatsapp`
5. En **Token de verificación** (Verify token) escribe la misma frase que pusiste en `WHATSAPP_VERIFY_TOKEN`.
6. Toca **Verificar y guardar** (Verify and save).
   - Si dice «No se pudo validar la URL de devolución de llamada»: aún no se redesplegó con las variables, o el token
     no es idéntico (revisa mayúsculas y que no haya espacios).
7. Abajo, en **Campos de webhook** (Webhook fields), toca **Administrar** (Manage).
8. En la fila **messages** pon el interruptor en **Suscrito** (Subscribe). Toca **Listo**.

### 4.2 App secret

1. Misma app → menú izquierdo **Configuración de la app** (App settings) → **Básica** (Basic).
2. En **Clave secreta de la app** (App secret) toca **Mostrar** (te pide la contraseña de Facebook).
3. Con el formulario de Vercel ya abierto (`WHATSAPP_APP_SECRET`), copia y pega. Nada más.

### 4.3 Phone number ID

1. **WhatsApp** → **Configuración de la API** (API Setup).
2. En el paso 1 (Enviar y recibir mensajes), bajo **De** (From), aparece **Identificador del número de teléfono**
   (Phone number ID): son solo dígitos. No es tu teléfono. Cópialo y pégalo en `WHATSAPP_PHONE_NUMBER_ID`
   (Vercel y GitHub).

### 4.4 Token: temporal vs permanente

- **Temporal:** en Configuración de la API, botón **Generar token de acceso**. Dura unas 24 horas. Sirve solo para
  pruebas manuales; **no** lo uses en GitHub.
- **Permanente (System User)**, para `WHATSAPP_ACCESS_TOKEN`:
  1. business.facebook.com → ⚙️ **Configuración del negocio** → **Usuarios** → **Usuarios del sistema** → **Agregar**.
  2. Nombre `vigilante-whatsapp`, rol **Administrador** → **Crear usuario del sistema**.
  3. **Agregar activos** → **Apps** → «Atomicvid Vigilante» con **Control total**; **Cuentas de WhatsApp** → tu cuenta
     con **Control total** → **Guardar**.
  4. **Generar token** → elige la app → caducidad **Nunca** → marca `whatsapp_business_messaging` y
     `whatsapp_business_management` → **Generar token**.
  5. Con el formulario del secreto de GitHub ya abierto (`WHATSAPP_ACCESS_TOKEN`), copia y pega. Meta lo muestra una sola vez.

### 4.5 Plantillas a registrar

1. business.facebook.com → **Administrador de WhatsApp** (WhatsApp Manager) → **Plantillas de mensajes** → **Crear plantilla**.
2. Categoría **Utilidad** (Utility), idioma **Español (México)** (`es_MX`).
3. Nombres y texto exacto: `docs/watcher-whatsapp.md` §6 (`atomivid_falla_cliente`, `atomivid_saldo_critico`,
   `atomivid_gasto_anormal`, `atomivid_solucion_propuesta`, `atomivid_incidente_resuelto`; 4 variables cada una).
4. Espera el estado **Aprobada**. El mensaje de prueba que Hans envió desde el panel no usa plantilla; las alertas
   reales **sí** lo necesitan.

## 5. Qué se verificó del endpoint (9-dic-2026)

- GET: `hub.mode=subscribe` + `hub.verify_token` en tiempo constante → `200 text/plain` con `hub.challenge`; si no
  coincide, o falta modo/challenge, o el challenge tiene caracteres raros → `403`; sin variables → `404`.
- POST: `X-Hub-Signature-256` = HMAC-SHA256 del cuerpo **crudo** (bytes) con `WHATSAPP_APP_SECRET`, tiempo constante;
  ausente o mala → `401`; sin secreto → `404`; cuerpo > 1 MB → `413`; JSON inválido firmado → `400`.
- Tras firma válida, los estados se guardan en la bandeja durable `whatsapp_webhook_events` antes del `200`; si no se
  pueden guardar → `503` (Meta reintenta; la reentrega es idempotente). Sin `WHATSAPP_PHONE_NUMBER_ID` → `404`. Se
  procesan todos los estados del lote; nunca escribe en el log ni devuelve teléfonos, secretos ni detalles de error.
- Estados idempotentes: `sent < delivered < read`, `failed` solo antes de `delivered`; una reentrega no cambia nada
  (probado también en Postgres desechable).
- Ruta `dynamic = "force-dynamic"`, `runtime = "nodejs"`, respuestas `cache-control: no-store`.
- `src/proxy.ts` (corre en toda ruta) **antes** consultaba Supabase Auth también para el webhook; ahora deja pasar
  `/api/webhooks/*` sin tocar Auth (menos latencia y sin punto de falla ajeno a Meta).
