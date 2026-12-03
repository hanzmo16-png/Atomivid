# Corrector 2.0 — procedimiento ÚNICO de activación (Hans)

Refs.: t1051u (presupuesto), t1142u, t1144u. **HOLD y gasto USD 0 hasta el paso 13.** Una sola sesión, unos 40 min.
Usa un navegador con tu sesión de GitHub **hanzmo16-png** (y Vercel, equipo atomivid, para abrir la página del paso 1).
Nunca pegues claves en el chat: van solo en los formularios de GitHub.

## Las 3 Apps (lo que vas a ver al crearlas)
| App | Permisos del repositorio | Eventos | Webhook | Instalación | Environment |
|---|---|---|---|---|---|
| `atomivid-detector` | metadata:read, actions:read, checks:read, contents:read, deployments:read, issues:read, pull_requests:read | ninguno | **apagado** | Only select repositories → **Atomivid** | `corrector-detector` |
| `atomivid-corrector` | metadata:read, contents:**write**, pull_requests:**write** | ninguno | **apagado** | Only select repositories → **Atomivid** | `corrector-writer` |
| `atomivid-reviewer` | metadata:read, contents:read, checks:read, pull_requests:**write** | ninguno | **apagado** | Only select repositories → **Atomivid** | `corrector-reviewer` |

Las 3 son privadas (*Only on this account*). Ninguna tiene administration, workflows, secrets, environments, actions:write ni deployments:write.
El manifiesto de la página es idéntico a esta tabla (prueba 38 de CI y comprobación directa).

## A. Apps
1. Abre https://atomivid-git-grok-corrector-v2-atomivid.vercel.app/corrector-setup/index.html
   - Pulsa el botón 1 → revisa la tabla → **Create GitHub App**.
   - Se descarga un `.pem` y ves el **Client ID**. Anótalo.
2. Repite con los botones 2 y 3.
3. Instala cada App solo en Atomivid (*Only select repositories*):
   - https://github.com/apps/atomivid-detector/installations/new
   - https://github.com/apps/atomivid-corrector/installations/new
   - https://github.com/apps/atomivid-reviewer/installations/new
4. Si la página falla: https://github.com/settings/apps → la App → *Generate a private key*.

## B. Secretos y variables (solo tú; yo no los toco)
Para cada environment: variable = Client ID; secreto = contenido completo del `.pem`.
5. `corrector-detector`: https://github.com/hanzmo16-png/Atomivid/settings/environments/29083281722/edit
   - Variable `CORRECTOR_DETECTOR_CLIENT_ID`
   - Secreto `CORRECTOR_DETECTOR_PRIVATE_KEY`
6. `corrector-writer`: https://github.com/hanzmo16-png/Atomivid/settings/environments/29088100455/edit
   - Variable `CORRECTOR_CORRECTOR_CLIENT_ID`
   - Secreto `CORRECTOR_CORRECTOR_PRIVATE_KEY`
7. `corrector-reviewer`: https://github.com/hanzmo16-png/Atomivid/settings/environments/29083283437/edit
   - Variable `CORRECTOR_REVIEWER_CLIENT_ID`
   - Secreto `CORRECTOR_REVIEWER_PRIVATE_KEY`
8. Borra los 3 `.pem` de Descargas (o guárdalos en tu gestor de contraseñas).
9. OpenAI:
   - Crea el proyecto `atomivid-corrector`: https://platform.openai.com/settings/organization/projects. Pon USD 20 al mes; es **solo una alerta**.
   - Para un **tope duro**: saldo prepagado sin recarga automática: https://platform.openai.com/settings/organization/billing/overview
   - Crea una clave *Restricted* solo con *Model capabilities = Write*: https://platform.openai.com/api-keys
   - Guárdala como secreto `CORRECTOR_MODEL_API_KEY` en `corrector-hold`: https://github.com/hanzmo16-png/Atomivid/settings/environments/29066332485/edit
   - No reutilices el `OPENAI_API_KEY` del repo.
10. Variable de repo `CORRECTOR_MODEL` = `openai:gpt-6.2-sol`: https://github.com/hanzmo16-png/Atomivid/settings/variables/actions/new
11. (Opcional) `VERCEL_LOGS_READ_TOKEN` en `corrector-detector`; token con caducidad de 30 días: https://vercel.com/account/settings/tokens

## C. Fusiones (las haces tú; nadie más)
12. Revisa y fusiona **primero #391**, **luego #392**:
   - https://github.com/hanzmo16-png/Atomivid/pull/391
   - https://github.com/hanzmo16-png/Atomivid/pull/392

## D. Protecciones
13. Pon **Active** a cada ruleset (ya existen, apagados):
   - RF1: https://github.com/hanzmo16-png/Atomivid/settings/rules/28436221
   - RF2: https://github.com/hanzmo16-png/Atomivid/settings/rules/28436224
   - RF3: https://github.com/hanzmo16-png/Atomivid/settings/rules/28436226
14. Recomendado: `CORRECTOR_RUNNER_ENABLED` = `false` (el runner viejo de #390; así no conviven dos correctores): https://github.com/hanzmo16-png/Atomivid/settings/variables/actions

## E. Frase de activación
15. Responde en el chat exactamente: **«Autorizo activar el Corrector 2.0»**.
    Hasta recibir esa frase no se crea `CORRECTOR_V2_ENABLED` y todo sigue en HOLD.
16. Con tu frase, crea la variable de repo `CORRECTOR_V2_ENABLED` = `true`: https://github.com/hanzmo16-png/Atomivid/settings/variables/actions/new
17. Sigue [PRIMERA-REPARACION-REAL.md](PRIMERA-REPARACION-REAL.md).

## Apagado de emergencia
- `CORRECTOR_V2_ENABLED` = `false` (o bórrala). Revisan esta variable: gate, claim, pre-chequeo, model y publish.
- STOP persistente que el corrector no puede borrar: en https://github.com/hanzmo16-png/Atomivid/edit/corrector/state/corrector/state.json agrega
  `"ownerStop": {"at": "<fecha>", "by": "hanzmo16-png", "reason": "<motivo>"}`.
