# Corrector aislado en GitHub Actions (HOLD por defecto)

Workflow: `.github/workflows/corrector-isolated-runner.yml`. Contrato vigente:
`docs/final-integration/corrector-permissions.md` y `docs/final-integration/corrector-remediation-381/`.

La automatización nativa `Automation_59f94b8da0488191927ffdc612d86a9b` **sigue en pausa** y la variable
`AQL_CORRECTOR_ENABLED` no se usa ni se cambia. Este runner es un ejecutor distinto, solicitado por Hans
(t1045u/t1046u), que corre en GitHub Actions porque la interfaz nativa no ofrece estos controles.

## Requisitos del gate de #364 → mecanismo

| Requisito (#364 / contrato) | Mecanismo en Actions | Estado |
|---|---|---|
| Sin rutas de escritura compartidas | Runner efímero de GitHub, nuevo en cada job y borrado al terminar; checkout con `persist-credentials: false`; job del ejecutor con `GITHUB_TOKEN` `contents: read` (no puede hacer push) | Cubierto |
| Aislamiento de credenciales | `permissions: {}` global; el ejecutor solo recibe `CORRECTOR_CLAUDE_CODE_OAUTH_TOKEN` del environment `corrector-hold`; un paso comprueba que no hay secretos en el entorno ni credencial git persistida. Nunca se usa `OPENAI_API_KEY` ni API de pago | Cubierto |
| Allowlist efectiva previa a cada escritura | El ejecutor no tiene Bash ni web; `Edit`/`Write` solo para los archivos listados en la aprobación (subconjunto de `policy.ts`/`policy.test.ts`). Además, la única escritura durable (push) ocurre en otro job, después de re-verificar el diff con `scope-check.ts` leído de la base | Cubierto para el repositorio; dentro del runner desechable la restricción es la de permisos de herramientas de Claude Code |
| STOP / cancelación | `CORRECTOR_RUNNER_ENABLED` ≠ `true` → HOLD sin hacer nada; se relee al iniciar `publish`. A media ejecución: botón *Cancel workflow* o `gh run cancel <run-id> -R hanzmo16-png/Atomivid`. Rechazar la aprobación del environment también detiene | Cubierto |
| Límite 20 min | `timeout-minutes: 20` en el job del intento y límites por paso; GitHub lo mata al vencer | Cubierto |
| Un intento por aprobación | `concurrency` (un solo run activo, `cancel-in-progress: false`); falla si `github.run_attempt > 1`; el gate rechaza un `defect_id` que ya tuvo una ejecución `execute` | Cubierto |
| Identidad dedicada | Las escrituras salen como `github-actions[bot]` (no como `hanzmo16-png`) | Parcial: es identidad de Actions, no una GitHub App dedicada; los PR que crea `GITHUB_TOKEN` no disparan CI automáticamente |
| Aprobación inmutable de un defecto auténtico | `docs/final-integration/corrector-approvals/<id>.json` leído con `git show BASE_SHA:` (nunca del checkout); `approver`, `startSha`, `expiresAt`, `files`, `tests` validados; confirmación `LIBERAR-<id>` y aprobación humana del environment | Cubierto; hoy **no existe** ninguna aprobación en la base, así que `execute` falla cerrado |
| USD 0, sin merge/deploy/migraciones | Solo `workflow_dispatch`; nunca merge ni deploy; PR en borrador; ejecutor solo con token de suscripción (sin respaldo de API de pago) | Cubierto |

Lo que Actions **no** puede dar: activar o confinar la automatización nativa existente (su ID sigue pausado), ni una
GitHub App dedicada sin que Hans la cree.

## Modos

- `dry-run`: gate + aprobación del environment + pruebas de aislamiento + revisión de la aprobación. No ejecuta el
  agente ni escribe nada. `probe_sleep_seconds` (0–1500) permite probar cancelación y timeout.
- `execute`: requiere `CORRECTOR_RUNNER_ENABLED=true`, `confirm=LIBERAR-<id>`, aprobación válida en la base,
  `CORRECTOR_CLAUDE_CODE_OAUTH_TOKEN` en el environment y dos aprobaciones del environment (intento y publicación).
  Publica en `codex/aql-approved-policy-fix` (rama del contrato, sin force) y abre un PR **borrador**. Nunca fusiona.

## Pasos manuales de Hans

1. Environment `corrector-hold` con revisor obligatorio `hanzmo16-png`, ramas permitidas solo
   `claude/atomivid-mvp-setup-0079jv` (Settings → Environments).
2. Para `execute`: en ese environment, secreto `CORRECTOR_CLAUDE_CODE_OAUTH_TOKEN` (salida de `claude setup-token`,
   suscripción; sin él el runner se niega).
3. Para cada defecto: commit en la base de `docs/final-integration/corrector-approvals/<id>.json` con
   `defectId`, `approver: "hanzmo16-png"`, `startSha`, `files`, `maxLines`, `expiresAt`, `tests`, `description`.
4. STOP global: variable `CORRECTOR_RUNNER_ENABLED` = `false`.

## Validación local

`actionlint` 1.7.7 (con shellcheck) y `yamllint` sin errores. Simulación del verificador desde copia de la base:
diff permitido → OK; sin aprobación → `NO_VALID_APPROVAL_ON_BASE`; archivo fuera de alcance → `OUT_OF_APPROVED_SCOPE`;
`.github/` → `DENIED_PATH`.
