#!/usr/bin/env bash
# Respaldo lógico REAL de la base de producción y restauración aislada verificada (USD 0, accesos existentes).
#   1) Producción solo se LEE: cada sentencia va en una transacción READ ONLY explícita (el pooler ignora PGOPTIONS) y
#      pg_dump es de solo lectura por diseño (REPEATABLE READ, READ ONLY).
#   2) pg_dump -Fc de public, auth, storage y supabase_migrations (esquema + datos). No es un respaldo de código.
#   3) Se cifra (AES-256-CBC, SHA-256, PBKDF2 200 000 iteraciones) con la contraseña de la base ya existente como frase y se guarda
#      en un bucket PRIVADO de Supabase Storage del mismo proyecto (servicio existente, sin coste adicional). El texto
#      plano nunca sale del runner; no se sube a artefactos de GitHub (repositorio público).
#   4) Se DESCARGA de Storage, se descifra, se comprueban los sha256 y se restaura en un PostgreSQL 17 desechable.
#   5) Equivalencia: recuento por tabla dentro de [antes, después] del volcado, esquema (pg_dump --schema-only con
#      privilegios) idéntico y catálogo (funciones, disparadores, políticas, RLS, privilegios) idéntico.
# El log público solo lleva PASS/FAIL, totales y hashes. El informe con recuentos por tabla va cifrado junto al volcado.
set -uo pipefail
R=$(git rev-parse --show-toplevel); T=$(mktemp -d); PGBIN=${PGBIN:-/usr/lib/postgresql/17/bin}
# Alcance: TODOS los esquemas de la aplicación (incluidos podcast_editor, pi_internal…), más auth, storage y
# supabase_migrations. Se excluyen solo los esquemas del sistema y los que gestionan las extensiones de Supabase, que
# Supabase recrea y no se restauran en un PostgreSQL vanilla.
EXCLUDED="'pg_catalog','information_schema','pg_toast','extensions','graphql','graphql_public','realtime','_realtime','vault','pgsodium','pgsodium_masks','net','cron','supabase_functions','pgbouncer','_analytics','pg_temp_1','pg_toast_temp_1','topology','tiger','tiger_data'"
fail=0; pass(){ echo "PASS $*"; }; bad(){ echo "FAIL $*"; fail=1; }
URL=$(cd "$R" && npx tsx -e 'import { resolveConnection } from "./scripts/lib/supabase-db"; const c = resolveConnection(); if (!c) { process.exit(3) } process.stdout.write(c.connectionString)') || { echo "FAIL sin credencial de base de datos"; exit 1; }
PW=$(node -e 'const u=new URL(process.argv[1]); process.stdout.write(decodeURIComponent(u.password))' "$URL"); echo "::add-mask::$PW"; echo "::add-mask::$URL"
[ -n "${SUPABASE_URL:-}" ] && [ -n "${SUPABASE_SERVICE_ROLE_KEY:-}" ] || { echo "FAIL falta SUPABASE_URL/SUPABASE_SERVICE_ROLE_KEY para Storage"; exit 1; }
echo "::add-mask::$SUPABASE_SERVICE_ROLE_KEY"
export BKP_PASS="$PW"  # frase de cifrado: la contraseña de la base existente (quien restaura ya la necesita)
red(){ sed "s/$(printf '%s' "$PW" | sed 's/[][\/.^$*]/\\&/g')/***/g"; }
RO(){ { printf 'begin transaction read only;\n'; cat; printf '\nrollback;\n'; } | "$PGBIN/psql" "$URL" -X -qAt -v ON_ERROR_STOP=1 2>"$T/ro.err"; }

# --- 0) conexión y sesión de solo lectura demostrada ---
"$PGBIN/psql" "$URL" -X -v ON_ERROR_STOP=1 -c "select 1" >/dev/null 2>"$T/conn.err" || { bad "conexión: $(red < "$T/conn.err" | head -3)"; exit 1; }
ro=$(printf 'show transaction_read_only;' | RO); [ "$ro" = on ] && pass "transacción READ ONLY respetada por el pooler" || { bad "la transacción no es de solo lectura (\"$ro\"): $(red < "$T/ro.err" | head -3)"; exit 1; }
w=$(printf 'begin transaction read only;\ncreate temp table _probe(x int);\nrollback;\n' | "$PGBIN/psql" "$URL" -X -qAt 2>&1)
echo "$w" | grep -q "read-only transaction" && pass "escritura de prueba rechazada en producción" || { bad "la escritura de prueba no fue rechazada"; exit 1; }
SV=$(printf 'show server_version;' | RO); echo "INFO servidor PostgreSQL $SV; cliente $("$PGBIN/pg_dump" --version | awk '{print $3}')"
mapfile -t SCHEMAS < <(printf "select nspname from pg_namespace where nspname not in ($EXCLUDED) and nspname !~ '^pg_' order by 1;" | RO)
[ "${#SCHEMAS[@]}" -gt 0 ] || { bad "no se pudo leer la lista de esquemas"; exit 1; }
echo "INFO esquemas respaldados (${#SCHEMAS[@]}): ${SCHEMAS[*]}"
IN=$(printf "'%s'," "${SCHEMAS[@]}"); IN=${IN%,}
COUNTS="select table_schema||'.'||table_name, (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', table_schema, table_name), false, true, '')))[1]::text from information_schema.tables where table_type='BASE TABLE' and table_schema in ($IN) order by 1;"
echo "$COUNTS" | RO > "$T/before.txt" || { bad "recuento previo: $(red < "$T/ro.err" | head -2)"; exit 1; }
echo "INFO tablas en el alcance: $(wc -l < "$T/before.txt")"

# --- 1) volcado ---
DUMP=$T/atomivid.dump; NS=(); for s in "${SCHEMAS[@]}"; do NS+=(-n "$s"); done
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
"$PGBIN/pg_dump" "$URL" -Fc -Z 6 -b "${NS[@]}" -f "$DUMP" 2>"$T/dump.err" || { bad "pg_dump: $(red < "$T/dump.err" | head -3)"; exit 1; }
echo "$COUNTS" | RO > "$T/after.txt" || { bad "recuento posterior"; exit 1; }
"$PGBIN/pg_restore" --list "$DUMP" > "$T/toc.txt" 2>/dev/null && pass "volcado legible (pg_restore --list: $(grep -c ';' "$T/toc.txt") entradas)" || bad "el volcado no es legible"
SHA_PLAIN=$(sha256sum "$DUMP" | cut -d' ' -f1); echo "INFO volcado $(du -h "$DUMP" | cut -f1), sha256 ${SHA_PLAIN:0:16}…"
"$PGBIN/pg_dump" "$URL" --schema-only "${NS[@]}" -f "$T/prod-schema.sql" 2>>"$T/dump.err" || bad "pg_dump --schema-only"
CATALOG="$(sed "s/__SCHEMAS__/$IN/g" "$R/scripts/db-backup/catalog.sql")"; echo "$CATALOG" | RO > "$T/prod-catalog.txt" || bad "catálogo de producción"
# Lo que un volcado lógico de esquemas NO lleva y habría que recrear a mano: trabajos de pg_cron, publicaciones,
# políticas de realtime, pertenencia a roles y ajustes por rol/base. Va al informe cifrado; en el log solo cuántos hay.
: > "$T/outside.txt"
for q in "select 'cron|'||jobname||'|'||schedule||'|'||command from cron.job order by 1" \
         "select 'publication|'||pubname||'|'||schemaname||'.'||tablename from pg_publication_tables order by 1" \
         "select 'realtime_policy|'||policyname||'|'||tablename from pg_policies where schemaname='realtime' order by 1" \
         "select 'role_member|'||r.rolname||'>'||m.rolname from pg_auth_members a join pg_roles r on r.oid=a.roleid join pg_roles m on m.oid=a.member where m.rolname !~ '^pg_' order by 1" \
         "select 'setting|'||coalesce(r.rolname,'*')||'|'||array_to_string(s.setconfig,';') from pg_db_role_setting s left join pg_roles r on r.oid=s.setrole order by 1"; do
  printf '%s;' "$q" | RO >> "$T/outside.txt" 2>/dev/null || echo "unreadable|$(echo "$q" | cut -c1-40)" >> "$T/outside.txt"
done
echo "INFO fuera del volcado lógico (en el informe cifrado, para recrear a mano): $(cut -d'|' -f1 "$T/outside.txt" | sort | uniq -c | tr '\n' ' ')"

# --- 2) cifrado y subida a Storage privado ---
ENC=$T/atomivid-$STAMP.dump.enc
openssl enc -aes-256-cbc -md sha256 -pbkdf2 -iter 200000 -salt -pass env:BKP_PASS -in "$DUMP" -out "$ENC" || { bad "cifrado"; exit 1; }
SHA_ENC=$(sha256sum "$ENC" | cut -d' ' -f1)
H=(-H "Authorization: Bearer $SUPABASE_SERVICE_ROLE_KEY" -H "apikey: $SUPABASE_SERVICE_ROLE_KEY")
B="$SUPABASE_URL/storage/v1"; BUCKET=db-backups
code=$(curl -s -o "$T/b.json" -w '%{http_code}' "${H[@]}" "$B/bucket/$BUCKET")
if [ "$code" != 200 ]; then
  code=$(curl -s -o "$T/b.json" -w '%{http_code}' -X POST "${H[@]}" -H 'Content-Type: application/json' --data '{"id":"db-backups","name":"db-backups","public":false}' "$B/bucket")
  [ "$code" = 200 ] && pass "bucket privado $BUCKET creado" || { bad "crear bucket (HTTP $code)"; exit 1; }
fi
[ "$(jq -r '.public' "$T/b.json" 2>/dev/null)" != true ] || { bad "el bucket $BUCKET es PÚBLICO: no se sube nada"; exit 1; }
curl -s "${H[@]}" "$B/bucket/$BUCKET" | jq -e '.public == false' >/dev/null && pass "bucket $BUCKET privado" || { bad "no se pudo confirmar que el bucket es privado"; exit 1; }
PREFIX="production/$STAMP"; split -b 45m -d -a 3 "$ENC" "$T/part-"
n=0; for p in "$T"/part-*; do
  code=$(curl -s -o "$T/u.json" -w '%{http_code}' -X POST "${H[@]}" -H 'Content-Type: application/octet-stream' -H 'x-upsert: false' --data-binary @"$p" "$B/object/$BUCKET/$PREFIX/$(basename "$p")")
  [ "$code" = 200 ] || { bad "subida de $(basename "$p") (HTTP $code)"; exit 1; }; n=$((n+1)); done
pass "respaldo cifrado subido a Storage privado: $BUCKET/$PREFIX ($n parte(s), sha256 cifrado ${SHA_ENC:0:16}…)"

# --- 3) restauración aislada DESDE Storage ---
D=$T/dl; mkdir -p "$D"
curl -s "${H[@]}" -X POST -H 'Content-Type: application/json' --data "{\"prefix\":\"$PREFIX/\",\"limit\":1000}" "$B/object/list/$BUCKET" | jq -r '.[].name' | sort > "$T/names.txt"
[ "$(wc -l < "$T/names.txt")" = "$n" ] || { bad "Storage lista $(wc -l < "$T/names.txt") partes, esperadas $n"; exit 1; }
while read -r name; do curl -sf "${H[@]}" -o "$D/$name" "$B/object/$BUCKET/$PREFIX/$name" || { bad "descarga $name"; exit 1; }; done < "$T/names.txt"
cat "$D"/part-* > "$D/back.enc"; [ "$(sha256sum "$D/back.enc" | cut -d' ' -f1)" = "$SHA_ENC" ] && pass "lo descargado de Storage es idéntico a lo subido (sha256)" || { bad "sha256 del cifrado descargado"; exit 1; }
openssl enc -d -aes-256-cbc -md sha256 -pbkdf2 -iter 200000 -pass env:BKP_PASS -in "$D/back.enc" -out "$D/back.dump" || { bad "descifrado"; exit 1; }
[ "$(sha256sum "$D/back.dump" | cut -d' ' -f1)" = "$SHA_PLAIN" ] && pass "descifrado íntegro (sha256 del volcado original)" || { bad "sha256 tras descifrar"; exit 1; }
L=$T/local; P=55991; "$PGBIN/initdb" -D "$L" -U postgres --auth=trust >/dev/null
"$PGBIN/pg_ctl" -D "$L" -o "-p $P -k $T -c listen_addresses=''" -l "$T/pg.log" -w start >/dev/null
trap '"$PGBIN/pg_ctl" -D "$L" -m fast stop >/dev/null 2>&1 || true' EXIT
LQ=("$PGBIN/psql" -h "$T" -p "$P" -U postgres -X -qAt)
"${LQ[@]}" -d postgres -c "create database restored" >/dev/null
# Roles de producción (sin contraseñas ni atributos) para que propietarios, privilegios y políticas se restauren tal cual.
printf "select rolname from pg_roles where rolname !~ '^pg_' and rolname <> 'postgres' order by 1;" | RO > "$T/roles.txt"
while read -r r; do [ -n "$r" ] && "${LQ[@]}" -d postgres -c "do \$\$ begin if not exists (select 1 from pg_roles where rolname = '$r') then create role \"$r\" nologin; end if; end \$\$" >/dev/null 2>&1; done < "$T/roles.txt"
printf "select extname from pg_extension order by 1;" | RO > "$T/ext.txt"
"${LQ[@]}" -d restored -c "create schema if not exists extensions" >/dev/null
while read -r e; do [ -n "$e" ] && "${LQ[@]}" -d restored -c "create extension if not exists \"$e\" with schema extensions" >/dev/null 2>&1; done < "$T/ext.txt"
"$PGBIN/pg_restore" -h "$T" -p "$P" -U postgres -d restored "$D/back.dump" > "$T/restore.log" 2>&1; rc=$?
# Las líneas «ERROR:» de DDL no llevan datos (las de COPY sí podrían: se cuentan, no se imprimen).
# Al log solo la clase del error con los literales entre comillas simples tapados (pueden llevar valores); los
# identificadores entre comillas dobles se conservan. Cualquier error distinto del esperado hace FALLAR la verificación.
grep -E 'ERROR: ' "$T/restore.log" | sed -E "s/'[^']*'/'…'/g" | cut -c1-160 > "$T/restore.err"
unexpected=$(grep -vc 'schema "public" already exists' "$T/restore.err" || true)
echo "INFO pg_restore código $rc; errores: $(wc -l < "$T/restore.err") (esperados: schema public ya existe)"; sort "$T/restore.err" | uniq -c | sort -rn | head -10
[ "$unexpected" = 0 ] && pass "restauración sin errores inesperados" || bad "restauración con $unexpected errores inesperados"

# --- 4) equivalencia ---
echo "$COUNTS" | "${LQ[@]}" -d restored -v ON_ERROR_STOP=1 > "$T/restored.txt" || bad "recuento de la copia"
python3 -I - "$T/before.txt" "$T/after.txt" "$T/restored.txt" > "$T/counts.txt" <<'PY'
import sys
rd=lambda p:{l.split('|')[0]:int(l.split('|')[1]) for l in open(p) if '|' in l}
b,a,r=map(rd,sys.argv[1:4]); bad=[t for t in b if t not in r or not (min(b[t],a.get(t,b[t]))<=r[t]<=max(b[t],a.get(t,b[t])))]
for t in sorted(b): print(f"{t}|{b[t]}|{a.get(t)}|{r.get(t)}|{'OK' if t not in bad else 'MISMATCH'}")
print(f"TOTAL tables={len(b)} mismatches={len(bad)} rows_restored={sum(r.values())} moving={sum(1 for t in b if a.get(t)!=b[t])}")
PY
tot=$(tail -1 "$T/counts.txt"); echo "INFO $tot"
echo "$tot" | grep -q 'mismatches=0' && pass "recuento por tabla restaurado dentro de [antes, después] en todas las tablas" || bad "recuentos distintos en alguna tabla (detalle en el informe cifrado)"
"$PGBIN/pg_dump" -h "$T" -p "$P" -U postgres restored --schema-only "${NS[@]}" -f "$T/rest-schema.sql"
# Referencia: el esquema de producción cargado en OTRA base local, para que ambos lados los analice el mismo servidor
# (PostgreSQL reescribe paréntesis redundantes de CHECK al analizar; así no hace falta normalizar nada).
"${LQ[@]}" -d postgres -c "create database prodschema" >/dev/null
"${LQ[@]}" -d prodschema -c "create schema if not exists extensions" >/dev/null
while read -r e; do [ -n "$e" ] && "${LQ[@]}" -d prodschema -c "create extension if not exists \"$e\" with schema extensions" >/dev/null 2>&1; done < "$T/ext.txt"
"$PGBIN/psql" -h "$T" -p "$P" -U postgres -X -q -d prodschema -f "$T/prod-schema.sql" > "$T/prodschema.log" 2>&1
"$PGBIN/pg_dump" -h "$T" -p "$P" -U postgres prodschema --schema-only "${NS[@]}" -f "$T/prod-reparsed.sql"
norm(){ grep -vE '^(--|SET |SELECT pg_catalog\.set_config|\\(un)?restrict )' "$1" | sed '/^$/d'; }
diff <(norm "$T/prod-reparsed.sql") <(norm "$T/rest-schema.sql") > "$T/schema.diff"; ds=$(grep -c '^[<>]' "$T/schema.diff")
[ "$ds" = 0 ] && pass "esquema restaurado idéntico al de producción (pg_dump --schema-only con privilegios)" || { bad "esquema: $ds líneas distintas (solo identificadores; cuerpos y literales omitidos):"; grep '^[<>]' "$T/schema.diff" | sed -E "s/^([<>]) *((CREATE|ALTER|GRANT|REVOKE|COMMENT)( [A-Z]+)*( ON)?( [A-Z]+)* [^ (]+).*/\1 \2/; t; s/^([<>]).*/\1 (línea de cuerpo omitida)/" | sort | uniq -c | head -20; }
echo "$CATALOG" | "${LQ[@]}" -d restored -v ON_ERROR_STOP=1 > "$T/rest-catalog.txt" || bad "catálogo de la copia"
[ "$(wc -l < "$T/prod-catalog.txt")" = 7 ] && [ "$(wc -l < "$T/rest-catalog.txt")" = 7 ] || bad "catálogo incompleto"
ACLD="$(sed "s/__SCHEMAS__/$IN/g" "$R/scripts/db-backup/acl.sql")"
echo "$ACLD" | RO > "$T/prod-acl.txt" || bad "privilegios de producción: $(red < "$T/ro.err" | head -2)"
echo "$ACLD" | "${LQ[@]}" -d restored -v ON_ERROR_STOP=1 > "$T/rest-acl.txt" || bad "privilegios de la copia"
# Nunca una comparación vacía: las dos listas deben tener una línea por relación del alcance.
[ -s "$T/prod-acl.txt" ] && [ -s "$T/rest-acl.txt" ] || bad "lista de privilegios vacía"
diff "$T/prod-acl.txt" "$T/rest-acl.txt" > "$T/acl.diff" && pass "privilegios por relación idénticos" || { bad "privilegios distintos en $(grep -c '^<' "$T/acl.diff") relaciones (nombres y roles, sin datos):"; grep '^[<>]' "$T/acl.diff" | cut -c1-240 | head -12; }
diff "$T/prod-catalog.txt" "$T/rest-catalog.txt" > "$T/catalog.diff" && pass "catálogo idéntico: $(paste -sd' ' "$T/prod-catalog.txt")" || { bad "catálogo distinto:"; cat "$T/catalog.diff"; }

SEQ="select schemaname||'.'||sequencename||'|'||coalesce(last_value::text,'-') from pg_sequences where schemaname in ($IN) order by 1;"
echo "$SEQ" | RO > "$T/prod-seq.txt"; echo "$SEQ" | "${LQ[@]}" -d restored -v ON_ERROR_STOP=1 > "$T/rest-seq.txt" || bad "secuencias de la copia"
unread=$(grep -c '|-$' "$T/prod-seq.txt" || true)
diff <(grep -v '|-$' "$T/prod-seq.txt") <(grep -Ff <(grep -v '|-$' "$T/prod-seq.txt" | cut -d'|' -f1 | sed 's/$/|/') "$T/rest-seq.txt") > "$T/seq.diff" \
  && pass "secuencias: last_value idéntico en $(grep -vc '|-$' "$T/prod-seq.txt") ($unread sin permiso de lectura en producción)" \
  || bad "secuencias distintas: $(grep -c '^<' "$T/seq.diff")"

# --- 5) informe privado (cifrado) y resultado ---
{ echo "respaldo $PREFIX sha256_plain=$SHA_PLAIN sha256_enc=$SHA_ENC server=$SV"; echo "tabla|antes|despues|restaurado|estado"; cat "$T/counts.txt"; echo "--- fuera del volcado lógico"; cat "$T/outside.txt"; echo "--- schema.diff"; cat "$T/schema.diff"; echo "--- seq.diff"; cat "$T/seq.diff"; echo "--- restore.log"; cat "$T/restore.log"; } > "$T/report.txt"
openssl enc -aes-256-cbc -md sha256 -pbkdf2 -iter 200000 -salt -pass env:BKP_PASS -in "$T/report.txt" -out "$T/report.enc"
curl -s -o /dev/null -w '%{http_code}' -X POST "${H[@]}" -H 'Content-Type: application/octet-stream' -H 'x-upsert: false' --data-binary @"$T/report.enc" "$B/object/$BUCKET/$PREFIX/report.txt.enc" | grep -q 200 && pass "informe cifrado guardado junto al respaldo" || bad "subida del informe"
[ "$fail" = 0 ] && echo "RESULT db-backup-verify: OK $BUCKET/$PREFIX sha256=$SHA_PLAIN" || echo "RESULT db-backup-verify: FAIL $BUCKET/$PREFIX"
exit $fail
