/**
 * Publicación: solo PR en BORRADOR. La interfaz no tiene merge ni deploy (el merge es exclusivo del propietario).
 */
import { execFileSync } from "node:child_process";

export type DraftPr = { url: string; number: number | null; draft: true; branch: string; forge: "local-bare" | "github" };
export interface DraftForge { openDraft(i: { workdir: string; branch: string; base: string; title: string; body: string }): Promise<DraftPr> }

const git = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/** Entorno aislado: empuja a un repositorio bare local y registra el PR borrador como archivo. */
export class LocalBareForge implements DraftForge {
  readonly prs: (DraftPr & { title: string; body: string; base: string })[] = [];
  constructor(private bareRemote: string) {}
  async openDraft(i: { workdir: string; branch: string; base: string; title: string; body: string }): Promise<DraftPr> {
    git(i.workdir, "push", this.bareRemote, `HEAD:refs/heads/${i.branch}`);
    const pr = { url: `file://${this.bareRemote}#${i.branch}`, number: this.prs.length + 1, draft: true as const, branch: i.branch, forge: "local-bare" as const, title: i.title, body: i.body, base: i.base };
    this.prs.push(pr); return pr;
  }
}

/** GitHub real con el token temporal de la App CORRECTOR (contents+pull_requests). Sin force push. */
export class GitHubDraftForge implements DraftForge {
  constructor(private repo: string, private token: string, private fetcher: typeof fetch = fetch) {}
  async openDraft(i: { workdir: string; branch: string; base: string; title: string; body: string }): Promise<DraftPr> {
    if (!/^corrector\/COR-[0-9]{8}-[a-f0-9]{10}$/.test(i.branch)) throw new Error("BRANCH_NOT_AUTHORIZED");
    const auth = Buffer.from(`x-access-token:${this.token}`).toString("base64");
    execFileSync("git", ["-c", `http.https://github.com/.extraheader=AUTHORIZATION: basic ${auth}`, "push", `https://github.com/${this.repo}.git`, `HEAD:refs/heads/${i.branch}`], { cwd: i.workdir, stdio: "ignore" });
    const r = await this.fetcher(`https://api.github.com/repos/${this.repo}/pulls`, { method: "POST", headers: { authorization: `Bearer ${this.token}`, accept: "application/vnd.github+json", "content-type": "application/json" },
      body: JSON.stringify({ title: i.title, body: i.body, head: i.branch, base: i.base, draft: true, maintainer_can_modify: false }) });
    if (!r.ok) throw new Error(`PR_CREATE_${r.status}`);
    const j = await r.json() as { html_url: string; number: number; draft: boolean };
    if (j.draft !== true) throw new Error("PR_NOT_DRAFT");
    return { url: j.html_url, number: j.number, draft: true, branch: i.branch, forge: "github" };
  }
}

export interface OwnerNotifier { notify(i: { dossierId: string; prUrl: string; summary: string }): Promise<{ channel: string; ref: string }> }
/** Entorno aislado: buzón en archivo. En producción, el PR borrador menciona a @hanzmo16-png (GitHub notifica al propietario). */
export class OutboxNotifier implements OwnerNotifier {
  readonly sent: { dossierId: string; prUrl: string; summary: string }[] = [];
  async notify(i: { dossierId: string; prUrl: string; summary: string }) { this.sent.push(i); return { channel: "outbox", ref: `${i.dossierId}#${this.sent.length}` }; }
}
