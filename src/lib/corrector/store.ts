/**
 * Estado del corrector con compare-and-swap (mismo mecanismo CAS por SHA de contenido que la cola AQL; no es una cola
 * paralela: los defectos de Mystery Shopper siguen viviendo en `state.json` de AQL y aquí solo se referencian por id).
 * Vive en su PROPIA rama huérfana `corrector/state` (excluida de Vercel) para que el ruleset permita a la App CORRECTOR
 * escribir solo en `corrector/**`: así nunca puede tocar la cola AQL (`automation/quality-loop-state`).
 */
import { randomUUID } from "node:crypto";
import type { Dossier } from "./types";

export const CORRECTOR_STATE_BRANCH = "corrector/state";

export class CasConflict extends Error { constructor() { super("CAS_CONFLICT"); } }
export interface CasDoc<T> { read(): Promise<{ value: T; revision: string | null }>; write(value: T, revision: string | null): Promise<void> }

export async function casUpdate<T, R>(doc: CasDoc<T>, mutate: (v: T) => R, retries = 5): Promise<R> {
  for (let i = 0; i < retries; i++) {
    const { value, revision } = await doc.read();
    const out = mutate(value);
    try { await doc.write(value, revision); return out; } catch (e) { if (!(e instanceof CasConflict)) throw e; }
  }
  throw new Error("CAS_RETRIES_EXHAUSTED");
}

export type Claim = { dossierId: string; token: string; actor: string; runId: string; baseSha: string; expiresAt: string };
export type CorrectorState = {
  version: "corrector-state/1";
  /** Espejo del interruptor CORRECTOR_V2_ENABLED en el último reclamo (lo reescribe cada `claim`). */
  enabled: boolean;
  /** STOP persistente del propietario: si existe, NINGUNA ejecución reclama ni llama al modelo, y nadie del corrector lo borra (solo Hans, editando este archivo). */
  ownerStop?: { at: string; by: string; reason: string } | null;
  dossiers: Dossier[];
  claims: Claim[];
  /** Intentos consumidos por expediente (uno por defecto, nunca se reinicia solo). */
  attempts: Record<string, number>;
  events: { at: string; text: string }[];
};
export const initialState = (): CorrectorState => ({ version: "corrector-state/1", enabled: false, dossiers: [], claims: [], attempts: {}, events: [] });

/** Doc en memoria con revisiones reales: sirve para pruebas y para el modo aislado. */
export class MemoryCasDoc<T> implements CasDoc<T> {
  private rev = 0; private data: string;
  constructor(initial: T) { this.data = JSON.stringify(initial); }
  async read() { return { value: JSON.parse(this.data) as T, revision: String(this.rev) }; }
  async write(v: T, revision: string | null) { if (revision !== String(this.rev)) throw new CasConflict(); this.data = JSON.stringify(v); this.rev++; }
  peek(): T { return JSON.parse(this.data) as T; }
}

/** Doc en la rama de estado de AQL vía API de contenidos (CAS por SHA). Escribe solo `corrector/<name>.json`. */
export class GitHubCasDoc<T> implements CasDoc<T> {
  constructor(private repo: string, private name: "state" | "cost", private initial: () => T, private token?: string, private fetcher: typeof fetch = fetch) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error("INVALID_REPO");
  }
  private get path() { return `corrector/${this.name}.json`; }
  private api(p: string, init: RequestInit = {}) {
    return this.fetcher(`https://api.github.com/repos/${this.repo}${p}`, { ...init, headers: { accept: "application/vnd.github+json", "content-type": "application/json", ...(this.token ? { authorization: `Bearer ${this.token}` } : {}) } });
  }
  async read() {
    const r = await this.api(`/contents/${this.path}?ref=${encodeURIComponent(CORRECTOR_STATE_BRANCH)}`);
    if (r.status === 404) return { value: this.initial(), revision: null };
    if (!r.ok) throw new Error(`CORRECTOR_STATE_READ_${r.status}`);
    const j = await r.json() as { content: string; sha: string };
    return { value: JSON.parse(Buffer.from(j.content, "base64").toString("utf8")) as T, revision: j.sha };
  }
  async write(v: T, revision: string | null) {
    if (!this.token) throw new Error("CORRECTOR_STATE_WRITE_NOT_CONFIGURED");
    if (!revision) await this.ensureBranch();
    const body: Record<string, string> = { message: `corrector ${this.name}`, branch: CORRECTOR_STATE_BRANCH, content: Buffer.from(JSON.stringify(v, null, 2) + "\n").toString("base64") };
    if (revision) body.sha = revision;
    const r = await this.api(`/contents/${this.path}`, { method: "PUT", body: JSON.stringify(body) });
    if (r.status === 409 || r.status === 422) throw new CasConflict();
    if (!r.ok) throw new Error(`CORRECTOR_STATE_WRITE_${r.status}`);
  }
  /** Crea la rama huérfana de estado (un solo README, sin historia del repo) si aún no existe. */
  private async ensureBranch() {
    const ref = await this.api(`/git/ref/heads/${CORRECTOR_STATE_BRANCH}`);
    if (ref.ok) return; if (ref.status !== 404) throw new Error(`CORRECTOR_STATE_REF_${ref.status}`);
    const tree = await this.api("/git/trees", { method: "POST", body: JSON.stringify({ tree: [{ path: "README.md", mode: "100644", type: "blob", content: "Estado del Corrector 2.0 (CAS). Rama huérfana: no se fusiona ni se despliega.\n" }] }) });
    if (!tree.ok) throw new Error(`CORRECTOR_STATE_TREE_${tree.status}`);
    const commit = await this.api("/git/commits", { method: "POST", body: JSON.stringify({ message: "corrector: rama de estado", tree: (await tree.json() as { sha: string }).sha, parents: [] }) });
    if (!commit.ok) throw new Error(`CORRECTOR_STATE_COMMIT_${commit.status}`);
    const created = await this.api("/git/refs", { method: "POST", body: JSON.stringify({ ref: `refs/heads/${CORRECTOR_STATE_BRANCH}`, sha: (await commit.json() as { sha: string }).sha }) });
    if (!created.ok && created.status !== 422) throw new Error(`CORRECTOR_STATE_REF_CREATE_${created.status}`); // 422 = otra ejecución la creó
  }
}

const ev = (s: CorrectorState, at: string, text: string) => { s.events = [...s.events, { at, text: text.slice(0, 300) }].slice(-500); };

/**
 * Reclamo CAS de un expediente VERDE: uno a la vez por expediente, un intento por expediente,
 * sin reclamo si STOP está activo o si Claude/Codex tienen reclamado el mismo defecto/módulo en AQL.
 */
export function claimDossier(s: CorrectorState, dossierId: string, actor: string, runId: string, baseSha: string, at: string, minutes: number, foreignClaims: { module?: string; aqlDefectId?: string; files?: string[] }[] = []): Claim {
  if (!s.enabled || s.ownerStop) throw new Error("STOPPED");
  const d = s.dossiers.find(x => x.id === dossierId);
  if (!d) throw new Error("DOSSIER_NOT_FOUND");
  if (s.claims.some(c => c.dossierId === dossierId && Date.parse(c.expiresAt) > Date.parse(at))) throw new Error("ALREADY_CLAIMED");
  if ((s.attempts[dossierId] ?? 0) >= 1) throw new Error("ATTEMPT_ALREADY_CONSUMED");
  if (d.tier !== "GREEN" || d.state !== "CLASSIFIED") throw new Error("NOT_GREEN_CLASSIFIED");
  if (Date.parse(d.expiresAt) <= Date.parse(at)) throw new Error("DOSSIER_EXPIRED");
  if (s.claims.some(c => Date.parse(c.expiresAt) > Date.parse(at))) throw new Error("CONCURRENT_RUN_FORBIDDEN");
  for (const f of foreignClaims) {
    if (f.aqlDefectId && f.aqlDefectId === d.aqlDefectId) throw new Error("CONFLICT_AGENT_CLAIM");
    if (f.files?.some(x => d.candidateFiles.includes(x))) throw new Error("CONFLICT_FILE_RESERVATION");
  }
  const claim: Claim = { dossierId, token: randomUUID(), actor, runId, baseSha, expiresAt: new Date(Date.parse(at) + minutes * 60_000).toISOString() };
  s.claims.push(claim); s.attempts[dossierId] = 1; d.state = "CLAIMED";
  ev(s, at, `claim ${dossierId} run=${runId}`);
  return claim;
}

export function releaseClaim(s: CorrectorState, token: string, at: string, finalState: Dossier["state"], reason: string) {
  const c = s.claims.find(x => x.token === token); if (!c) throw new Error("CLAIM_NOT_FOUND");
  s.claims = s.claims.filter(x => x.token !== token);
  const d = s.dossiers.find(x => x.id === c.dossierId); if (d) { d.state = finalState; d.reason = reason.slice(0, 200); }
  ev(s, at, `release ${c.dossierId} -> ${finalState} (${reason.slice(0, 80)})`);
}
