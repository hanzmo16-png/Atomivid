# Corrector 2.0 — lista ÚNICA y definitiva de acciones de Hans

Refs.: t1051u (presupuesto), t1142u, t1144u, **t1147u (simplificación)**. **HOLD y gasto USD 0 hasta la frase del paso 7.**
Sesión de GitHub **hanzmo16-png**. Nunca pegues claves en el chat: van solo en los formularios de GitHub/OpenAI.
💻 = hazlo en computadora (o iPad con Safari). 📱 = se puede desde el celular.

Quedan **8 acciones tuyas** (antes eran 17). Todo lo demás lo hace Grok por la API oficial de GitHub, sin tocar secretos.

## Tus acciones, en orden
1. 💻 **Crear las 3 Apps** (manifiesto oficial de GitHub, ya lleno): abre
   https://atomivid-git-grok-corrector-v2-atomivid.vercel.app/corrector-setup/index.html
   → botón 1 → **Create GitHub App** → vuelve solo → botones 2 y 3. Cada una descarga su `.pem`.
2. 📱/💻 **Instalar cada App solo en Atomivid** (*Only select repositories → Atomivid → Install*):
   - https://github.com/apps/atomivid-detector/installations/new
   - https://github.com/apps/atomivid-corrector/installations/new
   - https://github.com/apps/atomivid-reviewer/installations/new
3. 💻 **Pegar las 3 claves** (*Environment secrets → Add environment secret*, contenido completo del `.pem`):
   - `CORRECTOR_DETECTOR_PRIVATE_KEY` en https://github.com/hanzmo16-png/Atomivid/settings/environments/29083281722/edit
   - `CORRECTOR_CORRECTOR_PRIVATE_KEY` en https://github.com/hanzmo16-png/Atomivid/settings/environments/29088100455/edit
   - `CORRECTOR_REVIEWER_PRIVATE_KEY` en https://github.com/hanzmo16-png/Atomivid/settings/environments/29083283437/edit
   - Luego borra los 3 `.pem` de Descargas (o guárdalos en tu gestor de contraseñas).
   - **Protección de los 4 environments** (no se puede comprobar desde las sesiones de los agentes; solo tú la ves). En cada uno de
     `corrector-detector`, `corrector-writer`, `corrector-hold` y `corrector-reviewer`: *Deployment branches and tags* →
     *Selected branches* → solo `claude/atomivid-mvp-setup-0079jv`. En `corrector-hold`, además, *Required reviewers* =
     hanzmo16-png. Sin esto, un workflow escrito en otra rama podría pedir esas claves o saltarse tu aprobación del modelo.
   - Ya no tienes que copiar el Client ID: Grok pone las 3 variables `*_APP_ID` y verifica todo (paso G1).
4. 💻 **OpenAI (clave exclusiva con tope duro):**
   - Proyecto `atomivid-corrector`: https://platform.openai.com/settings/organization/projects (el límite de USD 20/mes ahí es **solo alerta**).
   - Tope duro: saldo prepagado **sin recarga automática**: https://platform.openai.com/settings/organization/billing/overview
   - Clave *Restricted* del proyecto, solo *Model capabilities = Write*: https://platform.openai.com/api-keys
   - Guárdala como secreto `CORRECTOR_MODEL_API_KEY` en `corrector-hold`: https://github.com/hanzmo16-png/Atomivid/settings/environments/29066332485/edit
   - No reutilices el `OPENAI_API_KEY` del repo.
5. 📱 **Fusionar #391 y luego #392** (cada uno: *Ready for review* → *Merge*). Grok te confirma antes que todo está en verde.
   - https://github.com/hanzmo16-png/Atomivid/pull/391
   - https://github.com/hanzmo16-png/Atomivid/pull/392
6. 📱 **Activar las protecciones** (ya existen, apagadas): *Enforcement status → Active → Save changes*:
   - RF1: https://github.com/hanzmo16-png/Atomivid/settings/rules/28436221
   - RF2: https://github.com/hanzmo16-png/Atomivid/settings/rules/28436224
   - RF3: https://github.com/hanzmo16-png/Atomivid/settings/rules/28436226
7. 📱 **Frase de activación** en el chat, exacta: **«Autorizo activar el Corrector 2.0»**. Sin ella todo sigue en HOLD.
8. 📱 **En cada reparación real:** aprueba o rechaza el job «Modelo (aprobación humana…)» (60 min; *Reject* = USD 0) y decide si fusionas el PR en borrador.
   Ver [PRIMERA-REPARACION-REAL.md](PRIMERA-REPARACION-REAL.md).

## Lo que hace Grok (sin secretos, por la API oficial de GitHub)
- **G0 (hecho el 2-dic-2026):** variable de repo `CORRECTOR_MODEL` = `openai:gpt-6.2-sol`. No arma nada: el gate solo mira `CORRECTOR_V2_ENABLED`.
- **G1 (tras tu paso 3):** `./preparar-variables.sh --apply`: pone el App ID público (6118832, 6118957, 6119069) y crea `CORRECTOR_DETECTOR_APP_ID`,
  `CORRECTOR_CORRECTOR_APP_ID` y `CORRECTOR_REVIEWER_APP_ID` en su environment; comprueba que los secretos existen
  (solo NOMBRES; nunca lee valores). Permisos, dueño e instalación «solo Atomivid» no se pueden leer con el token de Hans (las Apps son privadas):
  los comprueba el humo del Paso 0 con el token de cada App.
- **G2 (antes de tu paso 5):** confirma que las suites de #391 y #392 están en verde sobre el último SHA.
- **G3 (solo con tu frase del paso 7):** `CORRECTOR_RUNNER_ENABLED` = `false` (apagaba el runner viejo de #390; ese runner ya se retiró del repositorio y la variable quedó sin uso, pero no se borró), `CORRECTOR_V2_ENABLED` = `true`,
  y lanza el humo a USD 0 (Paso 0 de PRIMERA-REPARACION-REAL.md). Te pasa el id del run.

## Por qué estos 8 no los puede hacer nadie más que tú
- Crear/instalar Apps, claves `.pem`, clave y saldo de OpenAI: son credenciales y cuentas tuyas (regla: no crear ni modificar secretos).
- Fusiones y rulesets: regla «sin merge» y «nadie más fusiona»; las protecciones las enciende el dueño.
- Frase y aprobación del job del modelo: son tus dos puntos de control humano.

## Quitado de tu lista (t1147u)
Variables de App ID (×3), `CORRECTOR_MODEL`, `CORRECTOR_V2_ENABLED`, `CORRECTOR_RUNNER_ENABLED`, lanzar el humo y el token
opcional de Vercel (`VERCEL_LOGS_READ_TOKEN`, no hace falta para la fase 1; si algún día lo quieres: https://vercel.com/account/settings/tokens).

## Apagado de emergencia (📱)
- `CORRECTOR_V2_ENABLED` = `false` (o bórrala): https://github.com/hanzmo16-png/Atomivid/settings/variables/actions — lo revisan gate, claim, pre-chequeo, model y publish.
- STOP persistente que el corrector no puede borrar: en https://github.com/hanzmo16-png/Atomivid/edit/corrector/state/corrector/state.json agrega
  `"ownerStop": {"at": "<fecha>", "by": "hanzmo16-png", "reason": "<motivo>"}`.
- Cortar gasto: revoca la clave en https://platform.openai.com/api-keys.
