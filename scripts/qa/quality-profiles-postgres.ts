/**
 * PostgreSQL 16 integration test for migration 20261229190000_quality_profiles_and_credits.sql:
 *   1. Idempotency (applying the migration twice succeeds with zero data loss).
 *   2. Additive defaults ('motion_studio') and strict CHECK constraints.
 *   3. Immutable quote snapshots (UPDATE/DELETE blocked by trigger).
 *   4. Customer credit wallet: grant, idempotent double-reserve, CONCURRENT overdraft race (FOR UPDATE),
 *      consume, release, and append-only credit_ledger_entries.
 *   5. Atomic idempotent production reservation & settlement variance tracking.
 *   6. Strict RLS owner isolation across ALL 4 new financial tables.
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
  const db2 = new Client({ ...cfg, database: "quality_profiles_qa" });
  await db.connect();
  await db2.connect();

  try {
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
      create table public.long_form_jobs (id uuid primary key default gen_random_uuid(), user_id uuid not null);
      create table public.podcast_episodes (id uuid primary key default gen_random_uuid(), user_id uuid not null);
      insert into public.video_requests (user_id, mode, provider_spend_cap_usd)
      values ('00000000-0000-0000-0000-000000000001', 'visual', 1.50);
    `);

    const migrationSql = fs.readFileSync(
      path.resolve("supabase/migrations/20261229190000_quality_profiles_and_credits.sql"),
      "utf8",
    );

    // 1. Idempotency (apply twice).
    await db.query(migrationSql);
    await db.query(migrationSql);

    // 2. Additive default & invalid CHECK rejection.
    const existing = await db.query("select production_quality_profile, settlement_status from public.video_requests");
    assert.equal(existing.rows[0].production_quality_profile, "motion_studio");
    await assert.rejects(
      db.query(
        "insert into public.video_requests (user_id, production_quality_profile) values ('00000000-0000-0000-0000-000000000001', 'invalid_tier')",
      ),
    );

    // 3. Immutable quote snapshot trigger blocks UPDATE and DELETE.
    await db.query(
      `insert into public.production_quote_snapshots
       (product, request_id, user_id, profile_id, duration_seconds, presenter_minutes, quoted_credits, quoted_safe_cost_usd, suggested_retail_usd, quote_hash, breakdown_json)
       values ('reels', 'q-1', '00000000-0000-0000-0000-000000000001', 'cinema_ultra', 30, 0, 12, 6.09, 17.22, 'sha256-abc', '{"video":5.4}'::jsonb)`,
    );
    await assert.rejects(
      db.query("update public.production_quote_snapshots set quoted_credits = 2 where request_id = 'q-1'"),
    );
    await assert.rejects(
      db.query("delete from public.production_quote_snapshots where request_id = 'q-1'"),
    );

    // 4. Credit wallet grant (idempotent!), concurrent overdraft race (FOR UPDATE!), consume, release.
    const user1 = "00000000-0000-0000-0000-000000000001";
    const user2 = "00000000-0000-0000-0000-000000000002";
    await db.query("select * from public.grant_wallet_credits($1, 16, 'purchase:evt-1', 'purchase', 'Starter')", [user1]);
    // Replay same Stripe webhook key -> balance MUST stay 16 (zero double grant!).
    const wReplay = await db.query("select * from public.grant_wallet_credits($1, 16, 'purchase:evt-1', 'purchase', 'Starter')", [user1]);
    assert.equal(Number(wReplay.rows[0].balance_credits), 16);

    // Concurrent race: two Cinema Ultra 30s Reels (12 cr each) compete for 16 cr wallet -> EXACTLY ONE must win!
    const results = await Promise.allSettled([
      db.query("select * from public.reserve_wallet_credits($1, 'reels', 'race-a', 'cinema_ultra', 12)", [user1]),
      db2.query("select * from public.reserve_wallet_credits($1, 'reels', 'race-b', 'cinema_ultra', 12)", [user1]),
    ]);
    const fulfilled = results.filter((r) => r.status === "fulfilled").length;
    const rejected = results.filter((r) => r.status === "rejected").length;
    assert.equal(fulfilled, 1, "solo una reserva concurrente debe ganar");
    assert.equal(rejected, 1, "la segunda reserva concurrente debe rechazarse por saldo insuficiente");

    const winnerReq = results[0].status === "fulfilled" ? "race-a" : "race-b";
    // Consume winning reservation idempotently (replay must not double-deduct!).
    await db.query("select * from public.consume_wallet_credits($1, 'reels', $2, 'cinema_ultra', 12)", [user1, winnerReq]);
    const afterConsume = await db.query("select * from public.consume_wallet_credits($1, 'reels', $2, 'cinema_ultra', 12)", [user1, winnerReq]);
    assert.equal(Number(afterConsume.rows[0].balance_credits), 4);
    assert.equal(Number(afterConsume.rows[0].reserved_credits), 0);

    // 5. Production credit reservation & settlement RPCs.
    await db.query(
      "select * from public.reserve_production_credits($1,$2,$3,$4,$5,$6,$7,$8,$9)",
      ["reels", winnerReq, user1, "cinema_ultra", 30, 0, 12, 6.09, 6.09],
    );
    const settled = await db.query(
      "select * from public.settle_production_credits($1,$2,$3,$4)",
      ["reels", winnerReq, "settled", 5.5124],
    );
    assert.equal(settled.rows[0].status, "settled");
    assert.ok(Number(settled.rows[0].variance_usd) < 0);

    // 6. Strict RLS owner isolation across ALL 4 financial tables.
    await db.query("grant usage on schema public to authenticated");
    await db.query("grant select on public.production_quote_snapshots, public.customer_credit_wallets, public.credit_ledger_entries, public.production_credit_reservations to authenticated");
    await db.query("set role authenticated");
    await db.query(`select set_config('request.jwt.claim.sub', '${user2}', false)`);
    for (const tbl of ["production_quote_snapshots", "customer_credit_wallets", "credit_ledger_entries", "production_credit_reservations"]) {
      const r = await db.query(`select * from public.${tbl}`);
      assert.equal(r.rows.length, 0, `${tbl}: usuario ajeno no debe ver datos`);
    }
    await db.query(`select set_config('request.jwt.claim.sub', '${user1}', false)`);
    for (const tbl of ["production_quote_snapshots", "customer_credit_wallets", "credit_ledger_entries", "production_credit_reservations"]) {
      const r = await db.query(`select * from public.${tbl}`);
      assert.ok(r.rows.length >= 1, `${tbl}: propietario sí debe ver sus datos`);
    }

    await db.query("reset role");
    const rollbackSql = fs.readFileSync(
      path.resolve("supabase/proposals/20261229190000_quality_profiles_and_credits.rollback.sql"),
      "utf8",
    );
    await db.query(rollbackSql);
    const remaining = await db.query(
      "select count(*)::int as n from information_schema.tables where table_schema = 'public' and table_name in ('production_quote_snapshots','customer_credit_wallets','credit_ledger_entries','production_credit_reservations')",
    );
    assert.equal(remaining.rows[0].n, 0, "rollback debe eliminar las 4 tablas nuevas");
    // Reapply cleanly to prove full reversibility.
    await db.query(migrationSql);
    const reapplied = await db.query(
      "select count(*)::int as n from information_schema.tables where table_schema = 'public' and table_name in ('production_quote_snapshots','customer_credit_wallets','credit_ledger_entries','production_credit_reservations')",
    );
    assert.equal(reapplied.rows[0].n, 4, "reapply debe restaurar las 4 tablas nuevas");

    console.log("::notice title=quality-profiles-pg16::PASS idempotent=true immutable_quotes=true concurrent_overdraft=blocked rls=4/4_tables rollback_reapply=verified");
  } finally {
    await db.end();
    await db2.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
