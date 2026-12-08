// Precarga de prueba: GitHub API en memoria (persistida en MOCK_GH_STORE) para ejecutar `cli.ts claim` real sin red y a USD 0.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
const P = process.env.MOCK_GH_STORE;
const load = () => (existsSync(P) ? JSON.parse(readFileSync(P, "utf8")) : { files: {}, branch: false, calls: [] });
const save = s => writeFileSync(P, JSON.stringify(s));
const R = "/repos/hanzmo16-png/Atomivid";
const json = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
globalThis.fetch = async (url, init = {}) => {
  const s = load(); const u = new URL(String(url)); const m = init.method ?? "GET";
  s.calls.push(`${m} ${u.host}${u.pathname}`); save(s);
  if (u.host !== "api.github.com") return json({ message: "HOST_FORBIDDEN_IN_TEST" }, 599);
  const p = u.pathname;
  if (p === "/installation/repositories") return json({ repositories: [{ full_name: "hanzmo16-png/Atomivid" }] });
  if (p === `${R}/pulls`) return json([]);
  if (p === `${R}/git/ref/heads/corrector/state`) return s.branch ? json({ ref: "refs/heads/corrector/state" }) : json({}, 404);
  if (p === `${R}/git/trees` || p === `${R}/git/commits`) return json({ sha: "e".repeat(40) }, 201);
  if (p === `${R}/git/refs`) { if (s.branch) return json({}, 422); s.branch = true; save(s); return json({}, 201); }
  const c = p.startsWith(`${R}/contents/`) ? p.slice(`${R}/contents/`.length) : null;
  if (c && m === "GET") { const f = s.files[c]; return f ? json({ content: f.content, sha: f.sha }) : json({}, 404); }
  if (c && m === "PUT") {
    const b = JSON.parse(init.body); const cur = s.files[c];
    if (b.branch !== "corrector/state") return json({ message: "WRONG_BRANCH" }, 403);
    if ((cur?.sha ?? null) !== (b.sha ?? null)) return json({}, 409);
    s.files[c] = { content: b.content, sha: createHash("sha1").update(b.content).digest("hex") }; save(s); return json({ content: { sha: s.files[c].sha } }, 201);
  }
  return json({ message: "UNEXPECTED_IN_TEST" }, 599);
};
