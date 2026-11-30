# Logical restore fixture — #381

This gate never accepts a production URL or credentials. It creates a temporary PostgreSQL cluster listening only on a private Unix socket, creates two synthetic databases, exports a REPEATABLE READ snapshot, commits a concurrent source row, dumps using that snapshot and restores into the other empty database. It validates snapshot contents, concurrent source preservation, function, RLS, policy/grant enforcement and archive catalogue. The cluster is stopped and temporary fixture removed. It is not a backup of production, a second-host restoration, a Supabase extension compatibility certification or a dump of cluster-global roles.

Use existing PostgreSQL 17 tools and their matching share directory:

    python scripts/backup/isolated-logical-fixture.py --pg-bin /path/to/postgresql/17/bin --pg-share /path/to/share/postgresql/17 --workspace /tmp --output /tmp/logical-fixture-result.json

Ensure sufficient free temporary space first. On the current executor disk is constrained; the test used RAM temporary storage and emitted only its small result onto disk. Test result: 7 PASS. Initial 6 PASS/1 FAIL preserved: psql emitted a SET command tag, corrected with quiet mode; no production defect inferred.

## Actual production backup gate remains BLOCKED

Current runtime has neither SUPABASE_DB_URL nor SUPABASE_DB_PASSWORD / PG connection bindings. Repository and Production/orchestrator secret-name inspection returns 403, so their presence is UNKNOWN, not absent. Existing scripts/lib/supabase-db.ts and apply-supabase-migration.yml document the authorized bindings; do not dispatch the migration workflow to obtain a backup, because it can apply pending SQL. A service-role REST key cannot replace pg_dump access.

Minimum missing capability: an existing authorized PostgreSQL read connection available to the backup executor (SUPABASE_DB_URL, or the existing password plus confirmed session-pooler host/project), and a verified private destination. Do not print/copy credentials, rotate passwords, export plaintext customer data to public artifacts, or infer a pooler hostname automatically. Metadata API access alone is insufficient for a full logical dump.

Before actual backup: measure available storage; identify all required schemas/extensions/roles and ownership; choose a consistent snapshot and record same-snapshot counts; use pg_dump compatible with server PostgreSQL 17; preserve RLS, grants, functions and data; hash and transfer privately; restore into a compatible isolated instance with required global roles/extensions and verify schema/data/counts/ACLs. Include auth/storage metadata only under applicable private handling. Storage object bodies are not included in a PostgreSQL logical dump. Never restore into production.

Production metadata inspected read-only: Audio migration 20261127135449 (name audio_supply_authorization_contract_20261127050646) and three required installed functions exist. All three functions have explicit search_path and EXECUTE ACLs restricted to postgres/service_role. Cron-budget table absent. No migration has been repeated; no financial writes or cron activation performed. Production backup/restore is prerequisite to further authorized SQL.
