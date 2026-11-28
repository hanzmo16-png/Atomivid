/**
 * job-recovery — prueba AISLADA de interrupción de worker (orden t988u punto C, #320).
 * PostgreSQL local desechable (127.0.0.1) con las MIGRACIONES REALES de trabajos de guion documental
 * (durable_documentary_script_jobs, editorial_checkpoint, job_outcomes) y la regla real de la app `resumeRefusal`.
 * Núcleo sintético mínimo: pi_supply_policies(__global__) y video_requests (solo columnas usadas). Sin proveedores,
 * sin ledger ni reservas, sin datos productivos.
 * Fuera de alcance (declarado): la autorización durable de reanudación (pi_recovery_resume_authorization, en
 * supabase/proposals) y el presupuesto de recuperación; esos gates se prueban en sus suites propias.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Client } from "pg";
import { resumeRefusal, resumeConfirmation, type ResumeRow } from "../../../src/lib/video/long-form/script-job-resume";
import { recordEvidence } from "./evidence";

const port = Number(process.env.ISOLATED_PGPORT ?? 55499);
const enabled = !!process.env.ISOLATED_AUTH_URL; // mismo entorno aislado que las demás suites
const required = process.env.CI === "true" || process.env.ISOLATED_REQUIRED === "1";
const MIG = ["20261006180218_durable_documentary_script_jobs", "20261007003313_documentary_editorial_checkpoint", "20261007030000_documentary_job_outcomes"];

test("worker interrumpido: no pierde la propiedad por temporizador, el token viejo no cierra y la reanudación reclama de forma segura", { skip: !enabled && !required ? "entorno aislado no iniciado" : false }, async () => {
  const admin = new Client({ host: "127.0.0.1", port, user: "postgres", database: "postgres" });
  await admin.connect();
  const dbName = `jobrec_${randomUUID().replace(/-/g, "")}`;
  await admin.query(`create database ${dbName}`); await admin.end();
  const db = new Client({ host: "127.0.0.1", port, user: "postgres", database: dbName });
  await db.connect();
  try {
    await db.query(`
      do $$ begin
        if not exists (select from pg_roles where rolname='anon') then create role anon nologin; end if;
        if not exists (select from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
        if not exists (select from pg_roles where rolname='service_role') then create role service_role nologin bypassrls; end if;
      end $$;
      create schema auth; create table auth.users(id uuid primary key);
      create function auth.uid() returns uuid language sql stable as $f$ select null::uuid $f$;
      create table public.pi_supply_policies(provider text primary key, enabled boolean, max_concurrent integer);
      insert into public.pi_supply_policies values ('__global__', true, 1);
      create table public.video_requests(id uuid primary key, user_id uuid, topic text, style text, duration_seconds numeric, language text,
        mode text, aspect_ratio text, script_json jsonb, status text, progress_stage text);`);
    for (const m of MIG) await db.query(readFileSync(`supabase/migrations/${m}.sql`, "utf8"));

    const owner = randomUUID(), job = randomUUID();
    await db.query("insert into auth.users values ($1)", [owner]);
    await db.query(`insert into documentary_script_jobs(id,user_id,input_hash,topic,input) values ($1,$2,'h','Fixture',$3)`,
      [job, owner, { fields: { durationMinutes: 1, language: "es" } }]);
    const claim = async (t: string) => (await db.query("select claim_documentary_script_job($1,$2) r", [job, t])).rows[0].r.state as string;
    const slots = async () => (await db.query("select pi_worker_supply_slots() s")).rows[0].s as { active: number; free: number };
    const script = { editorial: { status: "approved" }, beats: [1, 2, 3, 4, 5] };
    const finish = (t: string) => db.query("select finish_documentary_script_job($1,$2,$3)", [job, t, script]);

    const A = randomUUID(), B = randomUUID(), C = randomUUID();
    assert.equal(await claim(A), "claimed");
    // Interrupción inyectada: el worker A muere sin confirmar. Nada lo libera por temporizador.
    assert.deepEqual([(await slots()).active, (await slots()).free], [1, 0], "el cupo sigue ocupado tras la interrupción");
    assert.equal(await claim(B), "running", "otro worker no roba el trabajo en ejecución");
    await assert.rejects(finish(B), /ownership lost/, "un token ajeno no puede cerrar el trabajo");

    const row = async () => (await db.query("select id,status,failure_kind,error_code,retry_count,run_token,updated_at::text,editorial_checkpoint from documentary_script_jobs where id=$1", [job])).rows[0] as ResumeRow;
    const req = { jobId: job, expectedErrorCode: "0badc0de", expectedRetryCount: 0, confirm: resumeConfirmation(job) };
    assert.equal(resumeRefusal(req, await row()), "job is running, not failed", "la app no reanuda un trabajo vivo");

    // El operador clasifica la interrupción (columna real failure_kind) y guarda punto de control; el token queda.
    await db.query(`update documentary_script_jobs set status='failed', failure_kind='technical', error_code='0badc0de',
      editorial_checkpoint=$2 where id=$1`, [job, { status: "unapproved", version: "1", script: {} }]);
    assert.equal(resumeRefusal(req, await row()), "a run token is still present", "sin limpiar el token no hay reanudación");
    await db.query("update documentary_script_jobs set run_token=null where id=$1", [job]);
    const r0 = await row();
    assert.equal(resumeRefusal(req, r0), null);
    assert.equal(resumeRefusal({ ...req, expectedErrorCode: "deadbeef" }, r0), "error code changed since it was reviewed");
    assert.equal(resumeRefusal({ ...req, confirm: "RESUME-x" }, r0), "missing or wrong confirmation");

    // Misma sentencia CAS que resumeScriptJob (status=failed y updated_at revisado).
    const cas = (u: string) => db.query(`update documentary_script_jobs set status='queued',run_token=null,failure_kind=null,error_code=null,error_message=null,stage='En cola',updated_at=clock_timestamp()
      where id=$1 and status='failed' and updated_at=$2::timestamptz returning id`, [job, u]);
    assert.equal((await cas(r0.updated_at)).rowCount, 1, "reencolado con CAS");
    assert.equal((await cas(r0.updated_at)).rowCount, 0, "un segundo reencolado con la misma vista no hace nada");
    assert.equal(await claim(C), "claimed", "el worker nuevo reclama el trabajo reanudado");
    await assert.rejects(finish(A), /ownership lost/, "el worker interrumpido no puede cerrar tarde");
    await finish(C);
    const done = (await db.query("select status, run_token from documentary_script_jobs where id=$1", [job])).rows[0];
    assert.deepEqual(done, { status: "completed", run_token: null });
    assert.equal((await db.query("select count(*)::int n from video_requests where user_id=$1 and status='script_ready'", [owner])).rows[0].n, 1, "un único resultado");
    assert.equal((await slots()).free, 1, "el cupo se libera al completar");

    recordEvidence("job-recovery", { interruptionInjected: true, slotHeldAfterInterruption: true, noSteal: true, foreignTokenRejected: true,
      liveJobNotResumable: true, tokenMustBeCleared: true, casRequeueOnce: true, newWorkerClaims: true, staleWorkerFinishRejected: true,
      singleResult: true, slotReleased: true, durableResumeAuthorization: "out-of-scope" });
  } finally { await db.end(); }
});
