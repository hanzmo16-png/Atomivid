# Aceptación aislada (orden t988u C/D) — workflow propuesto

El token de integración de Grok no tiene el permiso `workflow` de GitHub, así que Grok **no puede** crear ni modificar archivos en `.github/workflows/`. No se intentó ninguna vía alternativa.

`grok-isolated-acceptance.yml.txt` es el workflow listo para revisión. Corre en `pull_request` y en ejecución manual (no es un scheduler), sin secretos ni producción: levanta `scripts/mystery-shopper/isolated/auth-stack.sh` (GoTrue v2.199.0 + PostgreSQL + Mailpit en 127.0.0.1, binarios con sha256 fijado) y ejecuta `scripts/mystery-shopper/isolated/*.isolated.test.ts`.

Para activarlo, alguien con permiso `workflow` (Codex o Hans) debe copiarlo a `.github/workflows/` tras auditarlo. Mientras tanto, la evidencia se genera en local con el mismo script y se publica con su SHA-256.

Ejecución local reproducible:

```bash
eval "$(scripts/mystery-shopper/isolated/auth-stack.sh)"
ISOLATED_SOURCE_SHA=$(git rev-parse HEAD) ISOLATED_EVIDENCE_FILE=/tmp/isolated/evidence.jsonl \
  node --import tsx --test --test-concurrency=1 scripts/mystery-shopper/isolated/*.isolated.test.ts
```
