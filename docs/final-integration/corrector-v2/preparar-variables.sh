#!/usr/bin/env bash
# Corrector 2.0 — paso G1 de Grok (t1147u, actualizado t1374u): variables de App ID por la API oficial de GitHub.
# El token gh del propietario NO puede leer Apps privadas (GET /apps/{slug} → 404, /user/installations → 403), así que el
# workflow autentica con el App ID numérico (público, no es secreto; actions/create-github-app-token@v3 acepta `app-id`).
# NUNCA lee, crea ni modifica secretos (solo lista NOMBRES). No toca CORRECTOR_V2_ENABLED ni rulesets: no cambia el HOLD.
# Lo que no se puede leer aquí (permisos, dueño, instalación solo en Atomivid) lo comprueba el humo del Paso 0 con el token
# de cada App: create-github-app-token falla si faltan permisos y assertAppToken exige el slug y «solo Atomivid».
#   ./preparar-variables.sh           → solo verifica (no escribe nada)
#   ./preparar-variables.sh --apply   → además crea las 3 variables *_APP_ID en su environment
set -euo pipefail
R=hanzmo16-png/Atomivid; APPLY=${1:-}; fail=0
# kind environment variable secreto appId (los App ID los dio el propietario al crear las Apps; son públicos)
for row in "detector corrector-detector CORRECTOR_DETECTOR_APP_ID CORRECTOR_DETECTOR_PRIVATE_KEY 6118832" \
           "corrector corrector-writer CORRECTOR_CORRECTOR_APP_ID CORRECTOR_CORRECTOR_PRIVATE_KEY 6118957" \
           "reviewer corrector-reviewer CORRECTOR_REVIEWER_APP_ID CORRECTOR_REVIEWER_PRIVATE_KEY 6119069"; do
  read -r kind envn var sec id <<<"$row"; echo "== atomivid-$kind → $envn"
  cur=$(gh variable get "$var" -R "$R" -e "$envn" 2>/dev/null || true)
  if [[ "$cur" == "$id" ]]; then echo "  OK   variable $var = $id"
  elif [[ "$APPLY" == "--apply" ]]; then gh variable set "$var" -R "$R" -e "$envn" --body "$id" >/dev/null && echo "  HECHO variable $var = $id"
  else echo "  PENDIENTE variable $var = $id (correr con --apply)"; fi
  if gh secret list -R "$R" -e "$envn" --json name --jq '.[].name' | grep -qx "$sec"; then echo "  OK   secreto $sec existe (valor no leído)"; else echo "  FALTA secreto $sec (lo pega Hans)"; fail=1; fi
  extra=$(gh variable list -R "$R" -e "$envn" --json name --jq '.[].name' | grep -vx "$var" || true)
  [[ -z "$extra" ]] || { echo "  AVISO variables inesperadas en $envn: $extra"; fail=1; }
done
if gh secret list -R "$R" -e corrector-hold --json name --jq '.[].name' | grep -qx CORRECTOR_MODEL_API_KEY; then echo "OK   secreto CORRECTOR_MODEL_API_KEY en corrector-hold (valor no leído)"; else echo "FALTA secreto CORRECTOR_MODEL_API_KEY en corrector-hold"; fail=1; fi
m=$(gh variable get CORRECTOR_MODEL -R "$R" 2>/dev/null || true); [[ "$m" == "openai:gpt-6.2-sol" ]] && echo "OK   variable CORRECTOR_MODEL" || { echo "FALLA CORRECTOR_MODEL=$m"; fail=1; }
echo "CORRECTOR_V2_ENABLED=$(gh variable get CORRECTOR_V2_ENABLED -R "$R" 2>/dev/null || echo '(no existe → HOLD)')"
exit $fail
