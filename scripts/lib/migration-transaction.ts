/** Transaction ownership only. This does NOT admit SQL or replace the destructive-SQL detector.
 * Call only after the official selector, authorization, backup and original SQL safety checks. */
type Statement = { start: number; tokenStart: number; end: number; words: string[]; tokens: string[] };

function statements(sql: string, comment?: (start: number, end: number) => void): Statement[] {
  const out: Statement[] = [];
  let start = 0, i = 0, words: string[] = [], tokens: string[] = [], tokenStart = 0;
  while (i < sql.length) {
    if (sql.startsWith("--", i)) { const rest = /[\r\n]/.exec(sql.slice(i + 2)); const end = rest ? i + 2 + rest.index : sql.length; comment?.(i, end); i = rest ? end + 1 : end; continue; }
    if (sql.startsWith("/*", i)) {
      const commentStart = i;
      let depth = 1; i += 2;
      while (i < sql.length && depth) {
        if (sql.startsWith("/*", i)) { depth++; i += 2; }
        else if (sql.startsWith("*/", i)) { depth--; i += 2; }
        else i++;
      }
      if (depth) throw new Error("MIGRATION_UNTERMINATED_COMMENT");
      comment?.(commentStart, i);
      continue;
    }
    if (sql[i] === "'" || sql[i] === '"') {
      if (!tokens.length) tokenStart = i;
      const quote = sql[i];
      const quoteStart = i;
      const escaped = quote === "'" && /e/i.test(sql[i - 1] ?? "") && (i < 2 || !/[\w$]/.test(sql[i - 2]));
      let closed = false; i++;
      while (i < sql.length) {
        if (escaped && sql[i] === "\\") { i += 2; continue; }
        if (sql[i] === quote) {
          if (sql[i + 1] === quote) { i += 2; continue; }
          i++; closed = true; break;
        }
        i++;
      }
      if (!closed) throw new Error("MIGRATION_UNTERMINATED_QUOTE");
      tokens.push("<quoted>");
      if (quote === '"') words.push(sql.slice(quoteStart + 1, i - 1).replace(/""/g, '"').toUpperCase());
      continue;
    }
    const dollar = /^\$(?:[A-Za-z_][A-Za-z_0-9]*)?\$/.exec(sql.slice(i));
    if (dollar) {
      if (!tokens.length) tokenStart = i;
      tokens.push("<literal>");
      const end = sql.indexOf(dollar[0], i + dollar[0].length);
      if (end < 0) throw new Error("MIGRATION_UNTERMINATED_DOLLAR_QUOTE");
      i = end + dollar[0].length; continue;
    }
    if (sql[i] === ";") {
      if (tokens.length) out.push({ start, tokenStart, end: i + 1, words, tokens });
      start = ++i; words = []; tokens = []; continue;
    }
    const word = /^[A-Za-z_][A-Za-z_0-9$]*/.exec(sql.slice(i));
    if (word) { if (!tokens.length) tokenStart = i; words.push(word[0].toUpperCase()); tokens.push(word[0].toUpperCase()); i += word[0].length; }
    else { if (!/[ \t\n\r\f\v]/.test(sql[i])) { if (!tokens.length) tokenStart = i; tokens.push("<other>"); } i++; }
  }
  if (tokens.length) out.push({ start, tokenStart, end: sql.length, words, tokens });
  return out;
}

/** Read the ORIGINAL bytes for the safety detector first. Remove only an exact outer BEGIN/COMMIT pair.
 * Inner/top-level transaction controls fail closed; function/string/comment bodies remain byte-identical.
 * Lexing assumes PostgreSQL standard_conforming_strings=on, verified by applyMigrationTransaction. */
export function migrationTransactionBody(sql: string): string {
  const list = statements(sql);
  if (!list.length) throw new Error("MIGRATION_EMPTY");
  let body = sql, inner = list;
  if (list.length >= 2 && list[0].tokens.length === 1 && list[0].tokens[0] === "BEGIN"
      && list.at(-1)!.tokens.length === 1 && list.at(-1)!.tokens[0] === "COMMIT") {
    body = sql.slice(list[0].end, list.at(-1)!.tokenStart);
    inner = list.slice(1, -1);
  }
  if (!inner.length) throw new Error("MIGRATION_EMPTY");
  for (const { words, tokens } of inner) {
    if (["BEGIN", "COMMIT", "END", "ROLLBACK", "ABORT", "SAVEPOINT", "RELEASE", "START"].includes(words[0])
        || (words[0] === "PREPARE" && words[1] === "TRANSACTION")
        || (words[0] === "SET" && words.includes("STANDARD_CONFORMING_STRINGS"))
        // Do not attempt PostgreSQL Unicode-escape decoding: ambiguous SET names fail closed.
        || (words[0] === "SET" && words.includes("U") && tokens.includes("<quoted>")))
      throw new Error("MIGRATION_TRANSACTION_CONTROL_REFUSED");
  }
  return body;
}

export type MigrationClient = { query(sql: string, values?: unknown[]): Promise<{ rows?: Record<string, unknown>[] }> };
export class MigrationStateUncertainError extends Error {
  constructor(readonly phase: "commit" | "rollback", options: { cause: unknown }) {
    super(`MIGRATION_${phase.toUpperCase()}_UNCONFIRMED: reconcile the migration record before retrying`, options);
    this.name = "MigrationStateUncertainError";
  }
}

/** DDL and its bookkeeping share ONE real transaction. No retries, force flags, SQL allowlists or new grants. */
export async function applyMigrationTransaction(client: MigrationClient, name: string, originalSql: string): Promise<void> {
  const body = migrationTransactionBody(originalSql);
  const settings = await client.query("SHOW standard_conforming_strings");
  if (settings.rows?.[0]?.standard_conforming_strings !== "on") throw new Error("MIGRATION_STRING_MODE_UNVERIFIED");
  await client.query("BEGIN");
  let committing = false;
  try {
    await client.query(body);
    await client.query("insert into public._migrations_applied (name) values ($1)", [name]);
    committing = true;
    await client.query("COMMIT");
  } catch (cause) {
    if (committing) throw new MigrationStateUncertainError("commit", { cause });
    try { await client.query("ROLLBACK"); }
    catch (rollbackError) { throw new MigrationStateUncertainError("rollback", { cause: rollbackError }); }
    throw cause;
  }
}

/** Conservative detection VIEW ONLY: never rewrite the SQL buffer sent to PostgreSQL.
 * Preserve every legacy hit, then add whole-input matches with top-level comments masked.
 * Quoted strings/identifiers and dollar bodies remain intact, including function-body SQL.
 * This is not a full PostgreSQL security parser or permission to execute arbitrary migrations. */
export function migrationDestructiveLines(sql: string, destructivePattern: RegExp): string[] {
  const legacy = sql.split("\n").map((line, i) => ({ line, i: i + 1 }))
    .filter(({ line }) => new RegExp(destructivePattern.source, "i").test(line.split("--")[0]))
    .map(({ line, i }) => `  línea ${i}: ${line.trim()}`);
  const spans: [number, number][] = [];
  statements(sql, (start, end) => spans.push([start, end]));
  let cursor = 0, view = "";
  for (const [start, end] of spans) {
    view += sql.slice(cursor, start) + sql.slice(start, end).replace(/[^\r\n]/g, " ");
    cursor = end;
  }
  view += sql.slice(cursor);
  const lines = sql.split(/\r\n|\r|\n/);
  const pattern = new RegExp(destructivePattern.source, "gi");
  const added: string[] = [];
  for (const match of view.matchAll(pattern)) {
    const lineNumber = sql.slice(0, match.index).split(/\r\n|\r|\n/).length;
    added.push(`  línea ${lineNumber}: ${lines[lineNumber - 1].trim()}`);
  }
  return [...new Set([...legacy, ...added])];
}
