# Cadencia AQL — Vercel Cron → repository_dispatch (#320 B)

Causa raíz: el `schedule:` de GitHub Actions está siendo estrangulado a nivel de repositorio
(25 ejecuciones programadas en 4 workflows desde 11-25; ~1 por workflow cada 5–9 h). No es la expresión cron.

Diseño:
- `vercel.json` cron `23,53 * * * *` → `GET /api/cron/aql` (Pro: mínimo 1 min, precisión por minuto).
- La ruta exige `Authorization: Bearer $CRON_SECRET` (comparación en tiempo constante) y queda apagada
  salvo `AQL_CRON_ENABLED=true`.
- Deduplicación por franja de 30 min: no despacha si ya hay un `repository_dispatch` creado en la franja
  o si hay una ejecución del workflow en curso.
- Despacha `repository_dispatch` `aql-tick` con `client_payload.slot`; nunca registra ni devuelve el token.

Secretos (solo Vercel Production, tipo sensitive; nunca en código, mensajes ni logs):
- `AQL_DISPATCH_TOKEN`: token fine-grained, solo `hanzmo16-png/Atomivid`; Contents: Read and write
  (exigido por `POST /dispatches`), Actions: Read (deduplicación), Metadata: Read; con caducidad.
- `AQL_DISPATCH_REPO=hanzmo16-png/Atomivid`, `CRON_SECRET` (≥32 caracteres; ya lo usa /api/cron/supply).

Activación (en orden): token creado por Hans → variables en Vercel → workflow con `aql-tick` y sin
`schedule:` (requiere permiso `workflow`) → merge de este PR → `AQL_CRON_ENABLED=true`.
Verificación: solo ejecuciones `repository_dispatch`/`aql-tick` reales separadas ~30 min; las manuales no cuentan.
Reversión: `AQL_CRON_ENABLED=false` (efecto inmediato, sin despliegue) o revertir el PR.
