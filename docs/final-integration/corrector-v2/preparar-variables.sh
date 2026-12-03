#!/usr/bin/env bash
# Corrector 2.0 — lo que hace Grok DESPUÉS de que Hans crea e instala las 3 Apps (t1147u).
# Solo usa la API oficial de GitHub con la sesión gh de hanzmo16-png. NUNCA lee, crea ni modifica secretos
# (de los secretos solo lista NOMBRES). No toca CORRECTOR_V2_ENABLED ni rulesets: no cambia el HOLD.
#   ./preparar-variables.sh           → solo verifica (no escribe nada)
#   ./preparar-variables.sh --apply   → además crea las 3 variables *_CLIENT_ID (el Client ID es público, no es secreto)
set -euo pipefail
R=hanzmo16-png/Atomivid; APPLY=${1:-}; DIR=$(cd "$(dirname "$0")" && pwd); fail=0
check() { if [[ "$2" == "$3" ]]; then echo "  OK   $1"; else echo "  FALLA $1: esperado=$3 real=$2"; fail=1; fi; }
# La instalación "solo Atomivid" no se puede listar con un token de usuario (GitHub exige token de App):
# la verifica el propio workflow en el humo del Paso 0 (IDENTITY:INSTALLATION_NOT_SCOPED_TO_ATOMIVID).
for row in "detector corrector-detector CORRECTOR_DETECTOR_CLIENT_ID CORRECTOR_DETECTOR_PRIVATE_KEY" \
           "corrector corrector-writer CORRECTOR_CORRECTOR_CLIENT_ID CORRECTOR_CORRECTOR_PRIVATE_KEY" \
           "reviewer corrector-reviewer CORRECTOR_REVIEWER_CLIENT_ID CORRECTOR_REVIEWER_PRIVATE_KEY"; do
  read -r kind envn var sec <<<"$row"; slug="atomivid-$kind"; echo "== $slug → $envn"
  app=$(gh api "/apps/$slug") || { echo "  FALTA: la App $slug no existe todavía"; fail=1; continue; }
  want=$(jq -cS '.default_permissions' "$DIR/apps/$kind.manifest.json")
  check permisos "$(jq -cS '.permissions' <<<"$app")" "$want"
  check eventos "$(jq -c '.events' <<<"$app")" "[]"
  check dueño "$(jq -r '.owner.login' <<<"$app")" "hanzmo16-png"
  cid=$(jq -r '.client_id' <<<"$app")
  cur=$(gh variable get "$var" -R "$R" -e "$envn" 2>/dev/null || true)
  if [[ "$cur" == "$cid" ]]; then echo "  OK   variable $var"
  elif [[ "$APPLY" == "--apply" ]]; then gh variable set "$var" -R "$R" -e "$envn" --body "$cid" && echo "  HECHO variable $var = $cid"
  else echo "  PENDIENTE variable $var = $cid (correr con --apply)"; fi
  if gh secret list -R "$R" -e "$envn" --json name --jq '.[].name' | grep -qx "$sec"; then echo "  OK   secreto $sec existe (valor no leído)"; else echo "  FALTA secreto $sec (lo pega Hans)"; fail=1; fi
done
if gh secret list -R "$R" -e corrector-hold --json name --jq '.[].name' | grep -qx CORRECTOR_MODEL_API_KEY; then echo "OK   secreto CORRECTOR_MODEL_API_KEY en corrector-hold"; else echo "FALTA secreto CORRECTOR_MODEL_API_KEY en corrector-hold"; fail=1; fi
check "variable CORRECTOR_MODEL" "$(gh variable get CORRECTOR_MODEL -R "$R" 2>/dev/null || true)" "openai:gpt-6.2-sol"
echo "CORRECTOR_V2_ENABLED=$(gh variable get CORRECTOR_V2_ENABLED -R "$R" 2>/dev/null || echo '(no existe → HOLD)')"
exit $fail
