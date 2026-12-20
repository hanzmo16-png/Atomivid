import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { applyMigrationTransaction, migrationDestructiveLines, migrationTransactionBody, MigrationStateUncertainError, type MigrationClient } from "./migration-transaction";

test("only an outer exact wrapper is removed; function bodies and quoted transaction words survive", () => {
 const body="\ncreate function f() returns text language plpgsql as $f$BEGIN RETURN 'COMMIT; BEGIN;'; END$f$;\n";
 assert.equal(migrationTransactionBody("-- before\nBEGIN;"+body+"COMMIT; -- after"),body);
 const plain="select 'BEGIN;COMMIT;', E'escaped\\\' ;COMMIT;', \"COMMIT\"; /* nested /* COMMIT; */ still comment */";
 assert.equal(migrationTransactionBody(plain),plain);
});
test("partial, extra and alternative transaction controls fail before the first DB call", async()=>{
 for(const sql of ["BEGIN;SELECT 1;","SELECT 1;COMMIT;","BEGIN;SELECT 1;COMMIT;COMMIT;","BEGIN;SAVEPOINT x;COMMIT;","BEGIN;ROLLBACK;COMMIT;","END;","ABORT;","PREPARE TRANSACTION 'x';","START TRANSACTION;","BEGIN;SELECT 1;COMMIT AND CHAIN;","SET standard_conforming_strings=off;SELECT 1;"]){
  let calls=0;await assert.rejects(applyMigrationTransaction({query:async()=>{calls++;return {rows:[]};}},"x",sql),/MIGRATION_/);assert.equal(calls,0,sql);
 }
});
test("unterminated dollar quotes, strings and nested comments are rejected",()=>{
 for(const sql of ["select $$unterminated;", "select 'unfinished;", 'select "unfinished;', "/* outer /* inner */", "-- only comment"])
  assert.throws(()=>migrationTransactionBody(sql),/MIGRATION_/);
});
function client(failAt?:string, mode="on") {
 const calls:{sql:string;values?:unknown[]}[]=[];
 const db:MigrationClient={async query(sql,values){calls.push({sql,values});if(sql===failAt)throw new Error("fixture fault");return {rows:sql.startsWith("SHOW")?[{standard_conforming_strings:mode}]:[]};}};
 return {db,calls};
}
test("one transaction includes DDL and parameterized migration name before COMMIT",async()=>{
 const c=client();await applyMigrationTransaction(c.db,"name');COMMIT;--","BEGIN;CREATE TABLE t(x int);COMMIT;");
 assert.deepEqual(c.calls.map(x=>x.sql),["SHOW standard_conforming_strings","BEGIN","CREATE TABLE t(x int);","insert into public._migrations_applied (name) values ($1)","COMMIT"]);
 assert.deepEqual(c.calls[3].values,["name');COMMIT;--"]);
});
test("failure before bookkeeping or at bookkeeping rolls back, never commits",async()=>{
 for(const point of ["CREATE TABLE t(x int);","insert into public._migrations_applied (name) values ($1)"]){const c=client(point);await assert.rejects(applyMigrationTransaction(c.db,"x","BEGIN;CREATE TABLE t(x int);COMMIT;"),/fixture fault/);assert.equal(c.calls.at(-1)!.sql,"ROLLBACK");assert.ok(!c.calls.some(x=>x.sql==="COMMIT"));}
});
test("lost COMMIT acknowledgement is uncertain and never retried or declared rolled back",async()=>{
 const c=client("COMMIT");await assert.rejects(applyMigrationTransaction(c.db,"x","select 1;"),e=>e instanceof MigrationStateUncertainError&&e.phase==="commit");assert.equal(c.calls.filter(x=>x.sql==="COMMIT").length,1);assert.ok(!c.calls.some(x=>x.sql==="ROLLBACK"));
});
test("rollback failure and unknown SQL string mode stay explicit and fail closed",async()=>{
 const c=client(undefined,"off");await assert.rejects(applyMigrationTransaction(c.db,"x","select 1;"),/MIGRATION_STRING_MODE_UNVERIFIED/);assert.equal(c.calls.length,1);
 const db:MigrationClient={async query(sql){if(sql.startsWith("SHOW"))return {rows:[{standard_conforming_strings:"on"}]};if(sql!=="BEGIN")throw new Error("transport down");return {rows:[]};}};
 await assert.rejects(applyMigrationTransaction(db,"x","select 1;"),e=>e instanceof MigrationStateUncertainError&&e.phase==="rollback");
});
test("official destructive detector and target restrictions are not relaxed by transaction handling",()=>{
 const s=readFileSync("scripts/apply-supabase-migration.ts","utf8");
 assert.match(s,/const DESTRUCTIVE_PATTERN = \/\\b\(drop\\s\+table/);
 assert.ok(s.indexOf("const destructiveLines = findDestructiveLines(sql)")<s.indexOf("await applyMigrationTransaction(client, migrationName, sql)"));
 assert.match(s,/path\.join\(process\.cwd\(\), "supabase", "migrations"\)/);
 assert.doesNotMatch(s,/APPROVED_EXACT_SQL_EXCEPTION|--force|approvedSqlHash/);
});

// Reproductions from independent review of 805f97f: no SQL may be silently discarded.
test("malformed wrappers, trailing literals and quoted string-mode changes fail closed", async () => {
 for (const sql of [
  "BEGIN 123;SELECT 1;COMMIT;",
  "BEGIN;SELECT 1;COMMIT 123;",
  "BEGIN;SELECT 1;COMMIT;'ignored trailing statement';",
  "BEGIN;SELECT 1;COMMIT;123;",
  'SET "standard_conforming_strings"=off;SELECT 1;',
  'BEGIN;SET "standard_conforming_strings"=off;COMMIT;',
 ]) {
  let calls=0;
  await assert.rejects(applyMigrationTransaction({query:async()=>{calls++;return {rows:[]};}},"review",sql),/MIGRATION_TRANSACTION_CONTROL_REFUSED/);
  assert.equal(calls,0,sql);
 }
 assert.equal(migrationTransactionBody("SELECT 1; 'not silently discarded';"),"SELECT 1; 'not silently discarded';");
});

test("PostgreSQL CR line endings cannot hide transaction controls and Unicode is not SQL whitespace", async () => {
 for (const sql of [
  "SELECT 1; --comment\rCOMMIT; SELECT 2;",
  "SELECT 1; --comment\rROLLBACK; SELECT 2;",
  "SELECT 1; --comment\r\nCOMMIT; SELECT 2;",
  "BEGIN\u00a0;SELECT 1;COMMIT;",
  "BEGIN;SELECT 1;COMMIT\u2028;",
 ]) {
  let calls=0;await assert.rejects(applyMigrationTransaction({query:async()=>{calls++;return {rows:[]};}},"endings",sql),/MIGRATION_TRANSACTION_CONTROL_REFUSED/);assert.equal(calls,0);
 }
 assert.equal(migrationTransactionBody("BEGIN;--comment\rSELECT 1;COMMIT;"),"--comment\rSELECT 1;");
 assert.equal(migrationTransactionBody("SELECT 'unicode\u00a0literal';"),"SELECT 'unicode\u00a0literal';");
});

test("Unicode-escaped SET names fail closed instead of concealing a string-mode change", async () => {
 for (const sql of [
  String.raw`SET U&"standard\005fconforming_strings"=off;SELECT 1;`,
  String.raw`SET LOCAL U&"standard_conforming_str\0069ngs"=off;SELECT 1;`,
  String.raw`SET SESSION U&"standard!005fconforming_strings" UESCAPE '!'=off;`,
 ]) {
  let calls=0;await assert.rejects(applyMigrationTransaction({query:async()=>{calls++;return {rows:[]};}},"unicode",sql),/MIGRATION_TRANSACTION_CONTROL_REFUSED/);assert.equal(calls,0);
 }
});

const protectedPattern = /\b(drop\s+table|drop\s+column|truncate|delete\s+from|update\s+public\.|alter\s+column\s+\w+\s+type|rename\s+(table|column))\b/i;
test("destructive detector retains all legacy rejections and closes CR/literal gaps", () => {
 const cases = [
  "SELECT 1;--comment\rUPDATE public.synthetic_fixture SET x=1;",
  "SELECT '--literal'; UPDATE public.synthetic_fixture SET x=1;",
  "UPDATE\npublic.synthetic_fixture SET x=1;",
  "UPDATE/* comment */public.synthetic_fixture SET x=1;",
  "DO $$ BEGIN UPDATE public.synthetic_fixture SET x=1; END $$;",
 ];
 for (const sql of cases) assert.ok(migrationDestructiveLines(sql,protectedPattern).length>0, sql);
 for (const sql of ["DROP TABLE t;","ALTER TABLE t DROP COLUMN x;","TRUNCATE t;","DELETE FROM t;","UPDATE public.t SET x=1;","ALTER TABLE t ALTER COLUMN x TYPE text;","ALTER TABLE t RENAME COLUMN x TO y;"]) {
  const legacy=sql.split("\n").map((line,i)=>({line,i:i+1})).filter(({line})=>protectedPattern.test(line.split("--")[0])).map(({line,i})=>`  línea ${i}: ${line.trim()}`);
  const actual=migrationDestructiveLines(sql,protectedPattern);for(const hit of legacy)assert.ok(actual.includes(hit));
 }
 assert.deepEqual(migrationDestructiveLines("-- UPDATE public.t SET x=1;\rSELECT 1;",protectedPattern),[]);
 assert.deepEqual(migrationDestructiveLines("SELECT '--literal';",protectedPattern),[]);
 assert.throws(()=>migrationDestructiveLines("SELECT 1; /* unfinished",protectedPattern),/UNTERMINATED/);
});
