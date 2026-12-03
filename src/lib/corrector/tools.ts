/**
 * Herramientas controladas que recibe el modelo. Son las ÚNICAS vías de lectura/escritura:
 * sin shell, sin red, sin GitHub/Supabase/Vercel. Cada operación pasa por el supervisor.
 */
import { lstatSync, readFileSync, writeFileSync, realpathSync } from "node:fs";
import { join, relative, isAbsolute } from "node:path";
import type { Supervisor } from "./supervisor";

export function countChangedLines(before: string, after: string): number {
  const a = before.split("\n"), b = after.split("\n");
  // LCS acotado (archivos pequeños de la allowlist): líneas añadidas + eliminadas.
  const n = a.length, m = b.length; if (n * m > 4_000_000) return n + m;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  return n + m - 2 * dp[0][0];
}

export class ControlledTools {
  readonly edits: { path: string; lines: number }[] = [];
  constructor(private root: string, private sup: Supervisor) {}
  private resolve(p: string) {
    if (isAbsolute(p) || p.includes("..") || p.includes("\0")) throw new Error("PATH_ESCAPE");
    const full = join(this.root, p);
    const rel = relative(realpathSync(this.root), realpathSync(full));
    if (rel.startsWith("..") || isAbsolute(rel) || lstatSync(full).isSymbolicLink()) throw new Error("PATH_ESCAPE");
    return full;
  }
  read(path: string): string { this.sup.guard({ kind: "read", path }); return readFileSync(this.resolve(path), "utf8"); }
  /** Reemplaza el contenido completo de un archivo permitido; el supervisor mide y limita el diff. */
  write(path: string, content: string): void {
    const full = this.resolve(path);
    const before = readFileSync(full, "utf8");
    const lines = countChangedLines(before, content);
    this.sup.guard({ kind: "write", path, linesChanged: lines });
    writeFileSync(full, content); this.edits.push({ path, lines });
  }
}
