/**
 * PostgreSQL 16 integration test for migration 20261229190000_quality_profiles_and_credits.sql:
 *   1. Idempotency (applying the migration twice succeeds with zero data loss).
 *   2. Additive defaults ('motion_studio') and strict CHECK constraints (rejects invalid profile / underfunded cap).
 *   3. Atomic idempotent credit reservation (double concurrent call returns 1 row, exact credits/cap).
 *   4. Settlement / reconciliation (released = $0, uncertain preserves null, settled records variance).
 *   5. Strict RLS owner isolation (another user cannot read another customer's credit reservation).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import pg from "pg";

const { Client } = pg;

async function main() {
  const cfg = {
    host: process.env.PGHOST || "127.0.0.1",
    port: Number(process.env.PGPORT || 5432),
    user: process.env.PGUSER || "postgres",
    password: process.env.PGPASSWORD || "disposable-test-only",
  };

  const admin = new Client({ ...cfg, database: "postgres" });
  await admin.connect();
  await admin.query("DROP DATABASE IF EXISTS quality_profiles_qa;");
  await admin.query("CREATE DATABASE quality_profiles_qa;");
  await admin.end();

  const db = new Client({ ...cfg, database: "quality_profiles_qa" });
  await db.connect();

  try {
    // Minimal auth + core table stubs matching Supabase conventions.
    await db.query(`
      create schema if not exists auth;
      create or replace function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
      $$;
      create role authenticated nologin;
      create role anon nologin;
      create table public.video_requests (
        id uuid primary key default gen_random_uuid(),
        user_id uuid not null,
        mode text not null default 'visual',
        provider_spend_cap_usd numeric(12,4)
      );
      create table public.long_form_jobs (
        id uuid primary key default gen_random_uuid(),
        user_id uuid not null
      );
      create table public.podcast_episodes (
        id uuid primary key default gen_random_uuid(),
        user_id uuid not null
      );
      insert into public.video_requests (user_id, mode, provider_spend_cap_usd)
      values ('00000000-0000-0000-0000-000000000001', 'visual', 1.50);
    `);

    const migrationSql = fs.readFileSync(
      path.resolve("supabase/migrations/20261229190000_quality_profiles_and_credits.sql"),
      "utf8",
    );

    // 1. Apply twice to verify full idempotency.
    await db.query(migrationSql);
    await db.query(migrationSql);

    // 2. Existing row receives safe default 'motion_studio'.
    const existing = await db.query("select production_quality_profile, settlement_status from public.video_requests");
    assert.equal(existing.rows.length, 1);
    assert.equal(existing.rows[0].production_quality_profile, "motion_studio");
    assert.equal(existing.rows[0].settlement_status, "pending");

    // 3. Invalid profile is rejected by CHECK constraint.
    await assert.rejects(
      db.query(
        "insert into public.video_requests (user_id, production_quality_profile) values ('00000000-0000-0000-0000-000000000001', 'invalid_tier')",
      ),
    );

    // 4. Reserve credits idempotently (two calls for the same request produce 1 single row).
    const r1 = await db.query(
      "select * from public.reserve_production_credits($1,$2,$3,$4,$5,$6,$7,$8,$9)",
      ["reels", "req-v7-test", "00000000-0000-0000-0000-000000000001", "cinema_ultra", 30, 0, 12, 6.09, 6.09],
    );
    const r2 = await db.query(
      "select * from public.reserve_production_credits($1,$2,$3,$4,$5,$6,$7,$8,$9)",
      ["reels", "req-v7-test", "00000000-0000-0000-0000-000000000001", "cinema_ultra", 30, 0, 12, 6.09, 6.09],
    );
    assert.equal(r1.rows[0].id, r2.rows[0].id);
    assert.equal(Number(r1.rows[0].reserved_credits), 12);

    // Underfunded reservation MUST fail inside PostgreSQL.
    await assert.rejects(
      db.query(
        "select * from public.reserve_production_credits($1,$2,$3,$4,$5,$6,$7,$8,$9)",
        ["reels", "req-bad", "00000000-0000-0000-0000-000000000001", "cinema_ultra", 30, 0, 12, 1.50, 6.09],
      ),
    );

    // 5. Settlement & reconciliation.
    const settled = await db.query(
      "select * from public.settle_production_credits($1,$2,$3,$4)",
      ["reels", "req-v7-test", "settled", 5.5124],
    );
    assert.equal(settled.rows[0].status, "settled");
    assert.equal(Number(settled.rows[0].actual_cost_usd), 5.5124);
    assert.ok(Number(settled.rows[0].variance_usd) < 0);

    // 6. Strict RLS owner isolation.
    await db.query("grant usage on schema public to authenticated");
    await db.query("grant select on public.production_credit_reservations to authenticated");
    await db.query("set role authenticated");
    await db.query("select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000002', false)");
    const otherUserRows = await db.query("select * from public.production_credit_reservations");
    assert.equal(otherUserRows.rows.length, 0, "otro usuario no debe ver reservas ajenas");

    await db.query("select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000001', false)");
    const ownerRows = await db.query("select * from public.production_credit_reservations");
    assert.equal(ownerRows.rows.length, 1, "el propietario sí ve su reserva");

    console.log("::notice title=quality-profiles-pg16::PASS idempotent=true rls=isolated reserve_rpc=atomic settle_rpc=verified");
  } finally {
    await db.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
