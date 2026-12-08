/**
 * Corre las pruebas de cada categoría GREEN de `.github/corrector/policy.json` (versión del commit actual).
 * Imprime `FAIL <archivo de prueba>` por cada comando que falla (lo usa el detector) y termina con código 1.
 * Sin política → nada que vigilar (código 0).
 */
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { POLICY_PATH, validatePolicy } from "../../src/lib/corrector/policy";

if (!existsSync(POLICY_PATH)) { console.log(`sin ${POLICY_PATH}: nada que vigilar`); process.exit(0); }
const policy = validatePolicy(JSON.parse(readFileSync(POLICY_PATH, "utf8")));
let failed = 0;
for (const cat of policy.categories) for (const cmd of cat.tests) {
  const [bin, ...args] = cmd.split(" ");
  if (bin !== "node") { console.log(`SKIP (no es node): ${cmd}`); continue; }
  const isFile = (a: string) => /\.test\.tsx?$/.test(a);
  const flags = args.filter(a => !isFile(a)); if (!flags.includes("--test")) flags.push("--test");
  const r = spawnSync(process.execPath, [...flags, "--test-reporter=tap", ...args.filter(isFile)], { encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "/tmp", NODE_ENV: "test" }, timeout: 5 * 60_000 });
  process.stdout.write(r.stdout ?? ""); process.stderr.write(r.stderr ?? "");
  const file = args.find(a => /\.test\.tsx?$/.test(a)) ?? cmd;
  if (r.status === 0) console.log(`PASS ${file} [${cat.id}]`);
  else { failed++; console.log(`FAIL ${file} [${cat.id}]`); }
}
process.exit(failed ? 1 : 0);
