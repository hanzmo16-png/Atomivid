# Propuesta: identidad independiente y confinamiento del corrector autónomo (AQL)

**Estado: PROPUESTA PARA REVISIÓN FORMAL. No activa nada.** (orden t988u, #320)
- No crea ni instala ninguna GitHub App.
- No aplica rulesets ni protección de rama.
- No modifica permisos, entornos, secretos ni workflows.
- La automatización `Automation_59f94b8da0488191927ffdc612d86a9b` sigue en pausa.

Esta propuesta complementa el contrato vigente `docs/final-integration/corrector-permissions.md` (HOLD); no lo reemplaza.

## 1. Problema verificado (lectura, 2026-11-28)
| Hecho | Evidencia |
|---|---|
| Rama por defecto `claude/atomivid-mvp-setup-0079jv` sin protección | `GET /branches/…/protection` → 404 |
| Sin rulesets | `GET /rulesets` → `[]` |
| Todos los agentes (Claude, Codex, Grok) publican como `hanzmo16-png` | autores de commits/PR |
| Entorno `Production` sin reglas; `orchestrator` con política de rama | `GET /environments` |
| La rama del contrato `codex/aql-approved-policy-fix` no existe | `GET /branches/…` → 404 |

Consecuencia: hoy ningún control técnico distingue al corrector de un humano o de otro agente. El confinamiento depende solo de la disciplina.

## 2. Identidad independiente
GitHub App dedicada **`atomivid-aql-corrector`**, propiedad de la cuenta de Hans e instalada **solo** en `hanzmo16-png/Atomivid`.

| Permiso de la App | Nivel | Motivo |
|---|---|---|
| Metadata | read | obligatorio |
| Contents | **write** | empujar únicamente a `corrector/**` (lo limita el ruleset R2) |
| Pull requests | write | abrir o actualizar su propia PR (borrador) |
| Checks / Commit statuses | read | leer los gates |
| Issues | write | solo para comentar en #320 (opcional; puede ser read) |
| **Workflows, Actions, Administration, Secrets, Environments, Deployments, Members** | **sin acceso** | no puede cambiar CI, secretos, permisos ni desplegar |

- El token de instalación es de corta vida (1 h) y lo emite el orquestador solo mientras haya una aprobación vigente.
- La clave privada de la App queda fuera de la box y fuera de todo agente. La custodia Hans o el secreto del entorno `orchestrator`.
- Los commits salen como `atomivid-aql-corrector[bot]`, con lo que se pueden distinguir y auditar.

## 3. Rulesets propuestos (sin aplicar): ver `rulesets.proposed.json.txt`
- **R1 – Rama por defecto:**
  - PR obligatoria, 1 aprobación con *dismiss stale*, aprobación del último push por alguien distinto de quien empujó y resolución de conversaciones.
  - Checks requeridos: `regression`, `typecheck`, `pruebas`, `e2e`, `e2e-db`, `render`, `evidence` y `corrector-scope` (este solo aplica a PR del bot).
  - Bloquea force-push y borrado. **Sin bypass para la App.**
- **R2 – Ramas `corrector/**`:** solo la App crea y actualiza (bypass a nivel de ruleset solo para la App). Sin force-push.
- **R3 – Resto de ramas:** la App **no** puede crear, actualizar ni borrar. Se implementa con R3 sobre `~ALL` excluyendo `corrector/**`, con restricción de creación y actualización y bypass para la cuenta de Hans y el rol admin, no para la App.

⚠ **Límite:** mientras Claude, Codex y Grok compartan la identidad `hanzmo16-png`, R2 y R3 no pueden separar a los agentes entre sí. Solo separan al corrector. Que cada agente tenga identidad propia es una decisión aparte de Hans.

⚠ **Riesgo de aplicar R1:** exige revisión distinta del último empujador. Con una sola identidad humana, toda PR quedaría bloqueada hasta que la apruebe otra identidad (la App no aprueba). Aplicarlo requiere decidir antes quién revisa.

## 4. Check `corrector-scope` (propuesta): ver `corrector-scope.yml.txt` y el verificador **implementado y probado** `scripts/corrector/scope-check.ts` (+ `scope-check.test.ts`, en `test:unit`)
Solo se ejecuta en PR cuyo autor sea `atomivid-aql-corrector[bot]` y falla cerrado si:
- No existe el archivo de aprobación `docs/final-integration/corrector-approvals/<defect-id>.json` **en la rama base**, con defecto, SHA de inicio, lista de archivos, máximo de líneas, pruebas obligatorias y fecha de vencimiento.
- La aprobación no tiene el *approver* de Hans o ya venció.
- El `merge-base` de la PR ≠ SHA de inicio aprobado.
- Algún archivo cambiado está fuera de la lista aprobada **o** fuera de la allowlist global del contrato (`policy.ts`, `policy.test.ts`).
- Cambia algo en `.github/**`, `supabase/migrations/**`, `**/auth/**`, `**/billing/**`, `.env*`, `package*.json` o `vercel.json`.
- Suma más de 300 líneas cambiadas, o el límite aprobado si es menor.
- La rama no es `corrector/<defect-id>`.

## 5. Interruptor y operación
- Kill switch: variable de repositorio `AQL_CORRECTOR_ENABLED`. Sin `true`, el orquestador no emite el token. La revisa antes del claim, antes de cada escritura y antes de publicar.
- Un intento por aprobación, de 20 min como máximo, sin reintento automático. Usa el claim y el lease existentes (CAS).
- La fusión y el despliegue **no** son del corrector: los hace una persona tras CI y la auditoría cruzada (orden F).

## 6. Activación (cuando Hans lo autorice expresamente, por pasos)
1. Hans crea la App con los permisos de la tabla e instala solo en Atomivid.
2. Se crea `.github/workflows/corrector-scope.yml`. Hace falta un token con permiso `workflow`; Grok no lo tiene.
3. Se aplica R2/R3 y se verifica con un push de prueba de la App a una rama no permitida, que debe rechazarse.
4. Se decide quién revisa y luego se aplica R1.
5. Se reanuda la automatización con una primera aprobación de un solo defecto.

Cada paso es una operación protegida y exige una autorización separada, con nombre y SHA.

## 7. Condiciones para levantar el HOLD: estado verificable
| # | Condición | Estado | Evidencia o quién |
|---|---|---|---|
| 1 | Verificador de alcance implementado con límites probados (rama, aprobación en la base, dueño, SHA de inicio, vencimiento, pruebas, rutas prohibidas, allowlist global, binarios, ≤300 líneas) | ✅ código y 5 pruebas | `scripts/corrector/scope-check.test.ts` |
| 2 | Rollback probado: `git revert` del commit del corrector deja la base idéntica | ✅ prueba con git real | mismo archivo de pruebas |
| 3 | Identidad propia (GitHub App `atomivid-aql-corrector`) | ❌ no existe | **Hans**: crear la App (permiso protegido) |
| 4 | Workflow `corrector-scope.yml` activo y requerido | ❌ | **Hans o Codex**: hace falta un token con permiso `workflow`; requerirlo exige un ruleset |
| 5 | Rulesets R2/R3 aplicados y probados (rechazar un push de la App fuera de `corrector/**`) | ❌ | **Hans**: autorización específica para rulesets |
| 6 | Revisor distinto del empujador decidido y R1 aplicado | ❌ | **Hans**: decisión de gobernanza |
| 7 | Kill switch `AQL_CORRECTOR_ENABLED` creado (variable de repo, `false`) | ❌ | **Hans**: cambio de configuración del repo |
| 8 | Primera aprobación de un solo defecto (`corrector-approvals/<id>.json` en la base) | ❌ | **Hans** |

**Mientras 3–8 no estén cumplidas, el HOLD no se levanta.** Grok no ejecuta ninguno de esos pasos sin una autorización específica que nombre la operación.
