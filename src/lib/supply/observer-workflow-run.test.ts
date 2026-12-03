// Ejecuta el script REAL del paso del observador (supply-observe.yml) con bash -e, como GitHub, sobre un reloj
// simulado: `gh`, `node`, `date`, `sleep` y `timeout` son dobles en PATH, y el filtro jq del script se aplica de
// verdad a fixtures de runs/jobs con su propia línea de tiempo (cola, «Recorrido», fin, quality-loop omitido).
// Cubre lo que una regex sobre el YAML no puede: fallos transitorios de lectura, ciclos AQL en cola, schedules
// desfasados, observadores desplazados y que el saldo leído por cada ciclo tenga ≤ 5 min (BALANCE_STALE).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
// @ts-expect-error -- js-yaml (dependencia transitiva) no trae tipos; solo se usa load().
import { load as loadYaml } from "js-yaml";

const T0 = 1796230000; // reloj simulado (epoch s) = creación del observador
const SHA = "a".repeat(40);

type Wf = { jobs: { observe: { steps: { name?: string; run?: string }[] } } };
const wf = loadYaml(readFileSync(".github/workflows/supply-observe.yml", "utf8")) as Wf;
const script = wf.jobs.observe.steps.find((s) => s.name?.startsWith("Read billing endpoints"))!.run!;

type AqlRun = {
  id: number; event: string; createdAt: number;
  visibleAt?: number; // la API lo lista desde (por defecto createdAt)
  queuedUntil?: number; // quality-loop en cola hasta
  recorridoAt?: number; // empieza «Recorrido…» (lee provider-readiness); termina 60 s después
  skipped?: boolean; // quality-loop omitido (despliegue pending/Preview, mystery-shopper-run)
  sha?: string;
};
type Scenario = {
  event: "schedule" | "repository_dispatch" | "deployment_status" | "workflow_run";
  schedule?: string;
  aqlRunId?: string;
  runs?: AqlRun[];
  failReads?: number[]; // lecturas de monitor.ts (1-based) que fallan
};

function run(sc: Scenario) {
  const d = mkdtempSync(path.join(tmpdir(), "obs-"));
  const bin = path.join(d, "bin");
  mkdirSync(bin);
  writeFileSync(path.join(d, "clock"), String(T0));
  writeFileSync(path.join(d, "runs.json"), JSON.stringify((sc.runs ?? []).map((r) => ({ recorridoAt: r.createdAt + 65, ...r, sha: r.sha ?? SHA }))));
  const exe = (name: string, body: string) => {
    writeFileSync(path.join(bin, name), `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(path.join(bin, name), 0o755);
  };
  exe("date", `if [ "$1" = "+%s" ]; then cat "$OBS_DIR/clock"; else exec /bin/date "$@"; fi`);
  exe("sleep", `echo $(( $(cat "$OBS_DIR/clock") + \${1%.*} )) > "$OBS_DIR/clock"`);
  exe("timeout", `shift; exec "$@"`);
  exe("node", `case "$*" in *monitor.ts*) n=$(( $(cat "$OBS_DIR/reads" 2>/dev/null || echo 0) + 1 )); echo $n > "$OBS_DIR/reads"
  for f in $FAIL_READS; do [ "$f" = "$n" ] && { echo "FAIL $(cat "$OBS_DIR/clock")" >> "$OBS_DIR/log"; exit 1; }; done
  echo "READ $(cat "$OBS_DIR/clock")" >> "$OBS_DIR/log";; esac; exit 0`);
  exe("gh", `now=$(cat "$OBS_DIR/clock"); p=""; q="."
while [ $# -gt 0 ]; do case "$1" in api) ;; --jq) q="$2"; shift;; *) p="$1";; esac; shift; done
R="$OBS_DIR/runs.json"
case "$p" in
  */actions/runs/$GITHUB_RUN_ID) j="{\\"created_at\\":\\"$(/bin/date -u -d "@${T0}" +%Y-%m-%dT%H:%M:%SZ)\\"}";;
  */workflows/mystery-shopper.yml/runs*) j=$(jq --argjson now "$now" '{workflow_runs: [.[] | select((.visibleAt // .createdAt) <= $now) | {id, event, head_sha: .sha, created_at: (.createdAt | todate),
      status: (if (.skipped // false) or $now >= (.recorridoAt + 60) then "completed" elif $now < (.queuedUntil // 0) then "queued" else "in_progress" end)}]}' "$R");;
  */actions/runs/*/jobs) id=\${p%/jobs}; id=\${id##*/}
    j=$(jq --argjson now "$now" --argjson id "$id" '[.[] | select(.id == $id)][0] | if . == null then {jobs: []} elif (.skipped // false) then {jobs: [{name: "quality-loop", status: "completed", conclusion: "skipped", steps: []}]}
      else {jobs: [{name: "quality-loop", status: (if $now >= (.recorridoAt + 60) then "completed" elif $now < (.queuedUntil // 0) then "queued" else "in_progress" end),
        conclusion: (if $now >= (.recorridoAt + 60) then "success" else null end),
        steps: [{name: "Recorrido periódico no mutante", status: (if $now >= .recorridoAt then "in_progress" else "queued" end)}]}]} end' "$R");;
  *) exit 1;;
esac
printf '%s' "$j" | jq -r "$q"`);
  writeFileSync(path.join(d, "step.sh"), script);
  const r = spawnSync("bash", ["-e", path.join(d, "step.sh")], {
    encoding: "utf8",
    timeout: 120_000,
    env: {
      NODE_ENV: "test", PATH: `${bin}:/usr/bin:/bin`, OBS_DIR: d,
      GITHUB_REPOSITORY: "o/r", GITHUB_RUN_ID: "999", GITHUB_SHA: SHA, GITHUB_EVENT_NAME: sc.event,
      AQL_SCHEDULE: sc.schedule ?? "", AQL_RUN_ID: sc.aqlRunId ?? "", FAIL_READS: (sc.failReads ?? []).join(" "),
    },
  });
  const log = existsSync(path.join(d, "log")) ? readFileSync(path.join(d, "log"), "utf8") : "";
  const reads = [...log.matchAll(/^READ (\d+)$/gm)].map((m) => Number(m[1]));
  const end = Number(readFileSync(path.join(d, "clock"), "utf8"));
  return { status: r.status, out: r.stdout + r.stderr, reads, end };
}

/** Edad (s) del saldo más reciente cuando el ciclo AQL lee provider-readiness (∞ si no había ninguno). */
const ageAt = (reads: number[], at: number) => at - Math.max(-Infinity, ...reads.filter((t) => t <= at));
const fresh = (r: { reads: number[]; out: string }, at: number, max = 300) =>
  assert.ok(ageAt(r.reads, at) <= max, `saldo con ${ageAt(r.reads, at)} s al leer provider-readiness\n${r.out}`);

test("las herramientas del arnés existen (bash y jq; CI usa ubuntu-latest)", () => {
  for (const t of ["bash", "jq"]) assert.equal(spawnSync("which", [t]).status, 0, `${t} no disponible`);
});

test("una lectura fallida no termina el observador: reintenta y el ciclo lee saldo fresco", () => {
  const r = run({ event: "repository_dispatch", runs: [{ id: 7, event: "repository_dispatch", createdAt: T0, recorridoAt: T0 + 400 }], failReads: [2] });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /MONITOR_RETRY/);
  assert.match(r.out, /AQL_READINESS_REACHED id=7 state=reading/);
  fresh(r, T0 + 400);
});

test("un ciclo AQL en cola (queue: max) 12 min no agota el tope: se relee hasta «Recorrido»", () => {
  const r = run({ event: "deployment_status", runs: [{ id: 8, event: "deployment_status", createdAt: T0, queuedUntil: T0 + 720, recorridoAt: T0 + 1020 }] });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /AQL_READINESS_REACHED id=8/);
  assert.doesNotMatch(r.out, /AQL_WAIT_CAP_REACHED/);
  fresh(r, T0 + 1020, 140);
});

test("un ciclo que lleva 8 min EN EJECUCIÓN sin llegar a «Recorrido» agota su tope y el observador termina", () => {
  const r = run({ event: "deployment_status", runs: [{ id: 13, event: "deployment_status", createdAt: T0, recorridoAt: T0 + 5000 }] });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /AQL_WAIT_CAP_REACHED id=13/);
  assert.ok(r.end - T0 >= 480 && r.end - T0 <= 600, `terminó a los ${r.end - T0} s`);
});

test("reloj nativo (#399): el schedule de AQL llegó 5 min antes que el del observador y aún está en cola", () => {
  const r = run({ event: "schedule", schedule: "23,53 * * * *", runs: [{ id: 9, event: "schedule", createdAt: T0 - 300, queuedUntil: T0 + 150, recorridoAt: T0 + 200 }] });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /AQL_RUN_RESOLVED id=9 event=schedule/);
  fresh(r, T0 + 200);
});

test("reloj nativo: el ciclo AQL aparece 4 min después del observador; mientras tanto relee", () => {
  const created = T0 + 240;
  const r = run({ event: "schedule", schedule: "23,53 * * * *", runs: [{ id: 10, event: "schedule", createdAt: created, visibleAt: created + 10, recorridoAt: created + 260 }] });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /AQL_RUN_RESOLVED id=10/);
  fresh(r, created + 260, 140);
});

test("antes de #399 el reloj nativo acompaña al tick de Vercel del mismo minuto", () => {
  const r = run({ event: "schedule", schedule: "23,53 * * * *", runs: [{ id: 11, event: "repository_dispatch", createdAt: T0 + 5 }] });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /AQL_RUN_RESOLVED id=11 event=schedule/);
});

test("un observador que desplazó a otro sigue sirviendo al ciclo en cola que aquel acompañaba", () => {
  // Schedule entregado 10 min tarde: su ciclo hermano no existe en la ventana, pero el tick de hace 10 min sigue en
  // cola detrás de un despliegue. Sin este relevo el ciclo leería un saldo viejo (revisión independiente, defecto 1).
  const r = run({ event: "schedule", schedule: "23,53 * * * *", runs: [{ id: 14, event: "repository_dispatch", createdAt: T0 - 600, queuedUntil: T0 + 600, recorridoAt: T0 + 660 }] });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /AQL_RUN_RESOLVED id=none event=schedule/);
  assert.match(r.out, /AQL_NEXT_PENDING id=14/);
  assert.match(r.out, /AQL_READINESS_REACHED id=14/);
  fresh(r, T0 + 660, 140);
});

test("tras su ciclo atiende también al siguiente que sigue en cola", () => {
  const r = run({ event: "deployment_status", runs: [
    { id: 15, event: "deployment_status", createdAt: T0, recorridoAt: T0 + 60 },
    { id: 16, event: "repository_dispatch", createdAt: T0 + 30, queuedUntil: T0 + 400, recorridoAt: T0 + 460 },
  ] });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /AQL_READINESS_REACHED id=15[\s\S]*AQL_NEXT_PENDING id=16[\s\S]*AQL_READINESS_REACHED id=16/);
  fresh(r, T0 + 60); fresh(r, T0 + 460, 140);
});

test("resolución: descarta quality-loop omitido, otro evento u otro SHA, y elige el run más cercano", () => {
  const r = run({ event: "deployment_status", runs: [
    { id: 20, event: "deployment_status", createdAt: T0 - 5, skipped: true }, // pending/Preview: omitido
    { id: 21, event: "schedule", createdAt: T0 + 2 }, // otro evento
    { id: 22, event: "deployment_status", createdAt: T0 + 3, sha: "b".repeat(40) }, // otro SHA
    { id: 23, event: "deployment_status", createdAt: T0 - 100 }, // válido pero lejano
    { id: 24, event: "deployment_status", createdAt: T0 - 10 }, // válido y más cercano
  ] });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /AQL_RUN_RESOLVED id=24 event=deployment_status/);
});

test("ningún ciclo que acompañar: el */5 lee una vez y termina; sin ciclo hermano ni en cola, termina en su ventana", () => {
  const loose = run({ event: "schedule", schedule: "*/5 * * * *" });
  assert.equal(loose.status, 0, loose.out);
  assert.equal(loose.reads.length, 1);
  const none = run({ event: "deployment_status", runs: [] });
  assert.equal(none.status, 0, none.out);
  assert.match(none.out, /AQL_RUN_RESOLVED id=none/);
  assert.doesNotMatch(none.out, /AQL_NEXT_PENDING/);
  assert.ok(none.end - T0 <= 120, "ventana de 90 s para despliegues");
});

test("el bucle termina con mensaje antes del timeout del job aunque los ciclos se encadenen", () => {
  const runs: AqlRun[] = Array.from({ length: 8 }, (_, i) => ({ id: 30 + i, event: "repository_dispatch", createdAt: T0 + i, queuedUntil: T0 + 400 * (i + 1), recorridoAt: T0 + 400 * (i + 1) + 30 }));
  const r = run({ event: "repository_dispatch", runs });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /OBSERVER_TIME_CAP_REACHED/);
  assert.ok(r.end - T0 <= 1400, `terminó a los ${r.end - T0} s (timeout-minutes 30 incluye instalación)`);
});

test("sin ninguna lectura correcta en toda la ejecución el paso falla de forma visible", () => {
  const r = run({ event: "schedule", schedule: "*/5 * * * *", failReads: [1] });
  assert.notEqual(r.status, 0);
  const all = run({ event: "workflow_run", aqlRunId: "12", runs: [{ id: 12, event: "workflow_dispatch", createdAt: T0, recorridoAt: T0 + 300 }], failReads: Array.from({ length: 80 }, (_, i) => i + 1) });
  assert.notEqual(all.status, 0);
  assert.match(all.out, /NO_SUCCESSFUL_READ/);
});
