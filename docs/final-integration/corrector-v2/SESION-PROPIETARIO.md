# Corrector 2.0 — sesión única del propietario (Hans)

> **Sustituido (t1147u):** la lista vigente y más corta está en [SOLICITUD-UNICA-PROPIETARIO.md](SOLICITUD-UNICA-PROPIETARIO.md). Este documento queda como referencia detallada.

Todo lo que necesita tu intervención, en orden y en una sola sesión de unos 40 minutos. Nada de esto le cuesta dinero al corrector
hasta el paso 9, que es la primera ejecución que apruebas tú.
Ref.: t1051u (presupuesto de USD 0.50 por reparación, USD 2 al día y USD 20 al mes; OpenAI con una clave exclusiva).

> Usa un navegador con la sesión de GitHub **hanzmo16-png** y la de Vercel (equipo *atomivid*) abiertas.

## 1. Crear las 3 GitHub Apps (unos 10 min)
1. Abre **https://atomivid-git-grok-corrector-v2-atomivid.vercel.app/corrector-setup/index.html**.
   Vercel te va a pedir iniciar sesión porque la vista previa está protegida.
2. Pulsa **«1 · atomivid-detector»**. GitHub muestra *Create GitHub App for hanzmo16-png*. Revisa los permisos y pulsa **Create GitHub App**.
3. GitHub te regresa a la página de resultado, que hace esto:
   - Se descarga `atomivid-detector.private-key.pem`. La clave no se muestra en pantalla.
   - Ves el **Client ID** (empieza con `Iv`). Anótalo.
   - Tienes **1 hora** desde la creación para que la página canjee el código, y ocurre en automático.
     Si falla, ve a *Settings → Developer settings → GitHub Apps → la App → Private keys → Generate a private key* (plan B).
4. Pulsa **Instalar en Atomivid** → **Only select repositories** → **hanzmo16-png/Atomivid** → *Install*.
   No elijas «All repositories».
5. Regresa a la página y repite con **«2 · atomivid-corrector»** y **«3 · atomivid-reviewer»**.

## 2. Guardar Client ID y clave en su environment (unos 10 min)
Ve a *Atomivid → Settings → Environments*. Para cada environment, agrega la variable en **Environment variables**
y el secreto en **Environment secrets**. Para el secreto, pega el contenido completo del `.pem`, incluyendo las líneas BEGIN y END.

| App | Environment | Variable (Client ID) | Secreto (contenido del .pem) |
|---|---|---|---|
| atomivid-detector | `corrector-detector` | `CORRECTOR_DETECTOR_CLIENT_ID` | `CORRECTOR_DETECTOR_PRIVATE_KEY` |
| atomivid-corrector | `corrector-writer` | `CORRECTOR_CORRECTOR_CLIENT_ID` | `CORRECTOR_CORRECTOR_PRIVATE_KEY` |
| atomivid-reviewer | `corrector-reviewer` | `CORRECTOR_REVIEWER_CLIENT_ID` | `CORRECTOR_REVIEWER_PRIVATE_KEY` |

Después **borra los 3 `.pem`** de Descargas, o guárdalos en tu gestor de contraseñas.
**No los pongas como secretos del repositorio**: tienen que ir en su environment para que cada job vea solo el suyo.

## 3. OpenAI: proyecto y clave exclusivos (unos 10 min)
1. En https://platform.openai.com crea el proyecto **atomivid-corrector**: *Settings → Projects → Create*.
2. Dentro del proyecto:
   - Ve a *Limits → Model usage* y permite solo **gpt-6.2-sol**, si tu cuenta tiene esa opción.
   - Ve a *Limits → Budget* y pon **USD 20 al mes** con una alerta al 50 %.
   - **Ojo, siendo honestos:** el presupuesto de proyecto de OpenAI es **una alerta, no un tope duro**. OpenAI puede dejar pasar algo de consumo después de rebasarlo.
3. Para tener un **tope duro real**, en *Billing* usa saldo prepagado y **apaga la recarga automática** (*auto recharge OFF*).
   Lo ideal es hacerlo en una organización de OpenAI dedicada solo al corrector, con unos USD 20 de saldo.
   Así OpenAI no puede cobrar más de lo que cargaste.
4. Crea la clave en *API keys → Create new secret key*:
   - Proyecto: **atomivid-corrector**.
   - Permisos: **Restricted**, con solo *Model capabilities* (incluye `/v1/responses`) en *Write* y todo lo demás en *None*.
   - Nombre: `corrector-hold`.
5. En GitHub ve a *Environments → `corrector-hold` → Environment secrets* y agrega **`CORRECTOR_MODEL_API_KEY`** con esa clave.
   Ese environment es el único que la ve y requiere tu aprobación.
   **No reutilices** el `OPENAI_API_KEY` del repositorio.

El control principal es el guardián interno del corrector, que no depende de OpenAI:
- Antes de cada llamada **reserva el peor caso**: precio fijo × tokens máximos de entrada y salida, con un 10 % de margen.
  Hoy son USD 0.341, por debajo de los USD 0.50.
- Rechaza cualquier modelo que no tenga precio en la tabla.
- Concilia el costo con el `usage` real que devuelve OpenAI.
- Si el costo queda en duda, **se bloquea** hasta que tú lo revises.

## 4. (Opcional) Logs de Vercel en tiempo de ejecución (unos 3 min)
Esto no es necesario para detectar fallos de compilación de Producción: esos llegan por `deployment_status`, sin ningún secreto.
Solo hace falta para leer errores de runtime:
1. En Vercel ve a *Account Settings → Tokens → Create*:
   - Nombre: `corrector-logs-read`.
   - **Scope: el equipo atomivid**. Si tu plan permite token por proyecto, elige **solo el proyecto atomivid**.
   - **Expiración: 30 días**.
2. En GitHub ve a *Environments → `corrector-detector` → secret* y agrega **`VERCEL_LOGS_READ_TOKEN`**.

Honestidad: Vercel no tiene tokens de solo lectura. Este token puede hacer lo mismo que tú en ese alcance.
Por eso solo lo usa el job *detect*, en su propio environment, solo con llamadas GET, y con fecha de caducidad.

## 5. Variables del repositorio (1 min)
Ve a *Settings → Secrets and variables → Actions → Variables (Repository)*:
- `CORRECTOR_MODEL` = `openai:gpt-6.2-sol`
- `CORRECTOR_V2_ENABLED`: **no la crees todavía**. Va en el paso 8.

## 6. Revisar y fusionar (tú fusionas)
1. Fusiona **PR #391** (código, workflows y página de Apps).
2. Fusiona **PR #392**, que trae `.github/corrector/policy.json` y `.github/corrector/budget.json`.
   Ese `budget.json` lleva `authorized: true`, firmado con t1051u. El corrector solo acepta la autorización si `by` es `hanzmo16-png`.

## 7. Activar las protecciones (rulesets), unos 2 min
En *Settings → Rules → Rulesets* ya están creados **DESACTIVADOS** por mí:
- `CORRECTOR-RF1-default-branch-owner-only`
- `CORRECTOR-RF2-no-writes-outside-corrector-namespace`
- `CORRECTOR-RF3-no-tags-or-releases`

Abre cada uno y cambia *Enforcement status* a **Active**.

Con ellos activos:
- La App atomivid-corrector **no puede** empujar ni fusionar en la rama por defecto, ni escribir fuera de `corrector/**`, ni crear tags.
- La App atomivid-reviewer no puede escribir nada.

Tú (admin), Codex, Claude y Vercel quedan en *bypass*, así que su flujo no cambia.
GitHub no permite poner a «GitHub Actions» como bypass en un repositorio personal. Por eso RF2 deja libres
`automation/quality-loop-state` (cola AQL) y `dependabot/**`, y ningún workflow actual empuja a la rama por defecto.
Los rulesets viejos R1/R2/R3 (desactivados) quedan reemplazados; puedes dejarlos así.

## 8. Encender
Crea la variable de repositorio **`CORRECTOR_V2_ENABLED` = `true`**.

## 9. Primera ejecución real (tú apruebas el gasto)
Cuando falle una de las suites vigiladas, el workflow **Corrector 2.0** se dispara solo.
La suite *Corrector GREEN suite* corre en cada push a la rama por defecto.
- El run se detiene en el job **«Modelo (aprobación humana, solo clave del modelo)»**, en el environment `corrector-hold`.
- Te llega la notificación *Review deployments*.
- Revisa en el resumen del job *claim* qué se va a reparar y cuánto se reservó, y pulsa **Approve and deploy**.
- Tienes **60 min** para aprobar. Si apruebas tarde, el pre-chequeo se detiene antes de llamar al modelo y no se cobra nada.
- **Si no la quieres, pulsa *Reject*.** Así el job *publish* libera la reserva en USD 0 al momento.
  Si nada más la ignoras, GitHub deja el run en espera hasta 30 días, y mientras tanto esa reserva ocupa el único cupo concurrente.
- Resultado: un **PR en BORRADOR** `corrector/...` con el parche, las pruebas, el veredicto del revisor y el costo real. **Tú decides si lo fusionas.**

Interruptor de emergencia: borra `CORRECTOR_V2_ENABLED` o ponla en `false`.
