// Ejecuta el script REAL del paso del observador (supply-observe.yml) con bash -e, como GitHub, sobre un reloj
// simulado: `gh`, `node`, `date`, `sleep` y `timeout` son dobles en PATH y el filtro jq real se aplica a fixtures.
// Cubre lo que una regex sobre el YAML no puede: fallos transitorios de lectura, ciclos AQL en cola, entrega de
// los dos schedules con minutos de diferencia y que el saldo leído por el ciclo tenga ≤ 5 min (BALANCE_STALE).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, chmodSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
// @ts-expect-error -- js-yaml (dependencia transitiva) no trae tipos; solo se usa load().
import { load as loadYaml } from "js-yaml";

const T0 = 1796230000; // reloj simulado (epoch s) = creación del observador
const SHA = "a".repeat(40);
const RECORRIDO = "Recorrido periódico no mutante";

type Wf = { jobs: { observe: { steps: { name?: string; run?: string }[] } } };
const wf = loadYaml(readFileSync(".github/workflows/supply-observe.yml", "utf8")) as Wf;
const script = wf.jobs.observe.steps.find((s) => s.name?.startsWith("Read billing endpoints"))!.run!;

const hasTools = ["bash", "jq"].every((t) => spawnSync("which", [t]).status === 0);

type Scenario = {
  event: "schedule" | "repository_dispatch" | "deployment_status" | "workflow_run";
  schedule?: string;
  aqlRunId?: string; // workflow_run trae el id
  runs?: { id: number; event: string; createdAt: number; visibleAt?: number }[];
  queuedUntil?: number; // quality-loop en cola hasta (epoch)
  recorridoAt?: number; // el paso «Recorrido…» empieza
  failReads?: number[]; // índices (1-based) de lecturas de monitor.ts que fallan
};

function run(sc: Scenario) {
  const d = mkdtempSync(path.join(tmpdir(), "obs-"));
  const bin = path.join(d, "bin");
  spawnSync("mkdir", [bin]);
  writeFileSync(path.join(d, "clock"), String(T0));
  const exe = (name: string, body: string) => {
    writeFileSync(path.join(bin, name), `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(path.join(bin, name), 0o755);
  };
  exe("date", `if [ "$1" = "+%s" ]; then cat "$OBS_DIR/clock"; else /usr/bin/env -i /bin/date "$@"; fi`);
  exe("sleep", `echo $(( $(cat "$OBS_DIR/clock") + \${1%.*} )) > "$OBS_DIR/clock"`);
  exe("timeout", `shift; exec "$@"`);
  exe("node", `case "$*" in *monitor.ts*) n=$(( $(cat "$OBS_DIR/reads" 2>/dev/null || echo 0) + 1 )); echo $n > "$OBS_DIR/reads"
  for f in $FAIL_READS; do [ "$f" = "$n" ] && { echo "FAIL $(cat "$OBS_DIR/clock")" >> "$OBS_DIR/log"; exit 1; }; done
  echo "READ $(cat "$OBS_DIR/clock")" >> "$OBS_DIR/log";; esac; exit 0`);
  const runs = JSON.stringify(sc.runs ?? []);
  exe("gh", `now=$(cat "$OBS_DIR/clock"); p=""; q="."
while [ $# -gt 0 ]; do case "$1" in api) ;; --jq) q="$2"; shift;; *) p="$1";; esac; shift; done
iso() { /bin/date -u -d "@$1" +%Y-%m-%dT%H:%M:%SZ; }
case "$p" in
  */actions/runs/$GITHUB_RUN_ID) j="{\\"created_at\\":\\"$(iso ${T0})\\"}";;
  */workflows/mystery-shopper.yml/runs*) j=$(echo '${runs}' | jq --argjson now "$now" --arg sha "${SHA}" '{workflow_runs: [.[] | select((.visibleAt // 0) <= $now) | {id, event, head_sha: $sha, created_at: (.createdAt | todate)}]}');;
  */actions/runs/*/jobs)
    if [ "$now" -lt "\${QUEUED_UNTIL:-0}" ]; then st=queued; rs=queued
    elif [ "$now" -lt "$RECORRIDO_AT" ]; then st=in_progress; rs=queued
    else st=in_progress; rs=in_progress; fi
    j="{\\"jobs\\":[{\\"name\\":\\"quality-loop\\",\\"status\\":\\"$st\\",\\"conclusion\\":null,\\"steps\\":[{\\"name\\":\\"${RECORRIDO}\\",\\"status\\":\\"$rs\\"}]}]}";;
  *) exit 1;;
esac
printf '%s' "$j" | jq -r "$q"`);
  writeFileSync(path.join(d, "step.sh"), script);
  const r = spawnSync("bash", ["-e", path.join(d, "step.sh")], {
    encoding: "utf8",
    timeout: 60_000,
    env: {
      NODE_ENV: "test",
      PATH: `${bin}:/usr/bin:/bin`,
      OBS_DIR: d,
      GITHUB_REPOSITORY: "o/r",
      GITHUB_RUN_ID: "999",
      GITHUB_SHA: SHA,
      GITHUB_EVENT_NAME: sc.event,
      AQL_SCHEDULE: sc.schedule ?? "",
      AQL_RUN_ID: sc.aqlRunId ?? "",
      QUEUED_UNTIL: String(sc.queuedUntil ?? 0),
      RECORRIDO_AT: String(sc.recorridoAt ?? T0 + 65),
      FAIL_READS: (sc.failReads ?? []).join(" "),
    },
  });
  const log = existsSync(path.join(d, "log")) ? readFileSync(path.join(d, "log"), "utf8") : "";
  const reads = [...log.matchAll(/^READ (\d+)$/gm)].map((m) => Number(m[1]));
  const end = Number(readFileSync(path.join(d, "clock"), "utf8"));
  return { status: r.status, out: r.stdout + r.stderr, reads, end };
}

/** Edad (s) del saldo más reciente cuando el ciclo AQL lee provider-readiness. */
const ageAt = (reads: number[], at: number) => at - Math.max(...reads.filter((t) => t <= at));

test("una lectura fallida no termina el observador: reintenta y el ciclo lee saldo fresco", { skip: !hasTools }, () => {
  const recorridoAt = T0 + 400;
  const r = run({ event: "repository_dispatch", runs: [{ id: 7, event: "repository_dispatch", createdAt: T0 }], recorridoAt, failReads: [2] });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /MONITOR_RETRY/);
  assert.match(r.out, /AQL_READINESS_REACHED state=reading/);
  assert.ok(ageAt(r.reads, recorridoAt) <= 300, `edad ${ageAt(r.reads, recorridoAt)} s`);
});

test("un ciclo AQL en cola (queue: max) 12 min no agota el tope: se sigue releyendo hasta «Recorrido»", { skip: !hasTools }, () => {
  const queuedUntil = T0 + 720, recorridoAt = queuedUntil + 300;
  const r = run({ event: "deployment_status", runs: [{ id: 8, event: "deployment_status", createdAt: T0 }], queuedUntil, recorridoAt });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /AQL_READINESS_REACHED/);
  assert.doesNotMatch(r.out, /AQL_WAIT_CAP_REACHED/);
  assert.ok(ageAt(r.reads, recorridoAt) <= 140, `edad ${ageAt(r.reads, recorridoAt)} s`);
});

test("reloj nativo (#399): el schedule de AQL llegó 5 min antes que el del observador y aún está en cola", { skip: !hasTools }, () => {
  const recorridoAt = T0 + 200;
  const r = run({ event: "schedule", schedule: "23,53 * * * *", runs: [{ id: 9, event: "schedule", createdAt: T0 - 300 }], queuedUntil: T0 + 150, recorridoAt });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /AQL_RUN_RESOLVED id=9 event=schedule/);
  assert.ok(ageAt(r.reads, recorridoAt) <= 300, `edad ${ageAt(r.reads, recorridoAt)} s`);
});

test("reloj nativo: el ciclo AQL aparece 4 min después del observador; mientras tanto relee", { skip: !hasTools }, () => {
  const created = T0 + 240, recorridoAt = created + 260;
  const r = run({ event: "schedule", schedule: "23,53 * * * *", runs: [{ id: 10, event: "schedule", createdAt: created, visibleAt: created + 10 }], recorridoAt });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /AQL_RUN_RESOLVED id=10/);
  assert.ok(ageAt(r.reads, recorridoAt) <= 140, `edad ${ageAt(r.reads, recorridoAt)} s`);
});

test("antes de #399 el reloj nativo acompaña al tick de Vercel del mismo minuto", { skip: !hasTools }, () => {
  const r = run({ event: "schedule", schedule: "23,53 * * * *", runs: [{ id: 11, event: "repository_dispatch", createdAt: T0 + 5 }], recorridoAt: T0 + 70 });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /AQL_RUN_RESOLVED id=11 event=schedule/);
});

test("ningún ciclo que acompañar: el */5 lee una vez y termina; sin ciclo hermano, termina en su ventana", { skip: !hasTools }, () => {
  const loose = run({ event: "schedule", schedule: "*/5 * * * *" });
  assert.equal(loose.status, 0, loose.out);
  assert.equal(loose.reads.length, 1);
  const none = run({ event: "deployment_status", runs: [] });
  assert.equal(none.status, 0, none.out);
  assert.match(none.out, /AQL_RUN_RESOLVED id=none/);
  assert.ok(none.end - T0 <= 120, "ventana de 90 s para despliegues");
});

test("sin ninguna lectura correcta en toda la ejecución el paso falla de forma visible", { skip: !hasTools }, () => {
  const r = run({ event: "schedule", schedule: "*/5 * * * *", failReads: [1] });
  assert.notEqual(r.status, 0);
  const all = run({ event: "workflow_run", aqlRunId: "12", recorridoAt: T0 + 300, failReads: Array.from({ length: 60 }, (_, i) => i + 1) });
  assert.notEqual(all.status, 0);
  assert.match(all.out, /NO_SUCCESSFUL_READ/);
});
