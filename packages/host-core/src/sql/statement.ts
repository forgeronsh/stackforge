/**
 * Which statements an app may send: one that reads, or also one that changes rows when the
 * connector declares `write`. What starts or ends a transaction, or changes the session, is never
 * among them: the read-only transaction could be left with it.
 */
import { hostError } from "@stackforge/contracts/host-api";

import { Failure } from "../failure.ts";

/** Which database answers. */
export type SqlEngine = "postgres" | "mysql";

const READS = ["select", "with", "table", "values", "show", "explain"];
const WRITES = ["insert", "update", "delete", "merge", "replace", "call"];

/** Throws `forbidden_statement`, saying why, before any connection. */
export function checkStatement(engine: SqlEngine, sql: string, write: boolean): void {
  const word = (firstWord(engine, sql) ?? "").toLowerCase();
  if (READS.includes(word) || (write && WRITES.includes(word))) return;
  throw new Failure(
    hostError(
      "forbidden_statement",
      WRITES.includes(word)
        ? `This connector only reads, and \`${word}\` writes: declare \`write: true\` in app.ts.`
        : `A statement starts with one of: ${[...READS, ...(write ? WRITES : [])].join(", ")}.`,
    ),
  );
}

/**
 * The first word after the comments and the parentheses. Undefined in front of a comment that
 * MySQL runs.
 */
function firstWord(engine: SqlEngine, sql: string): string | undefined {
  let at = 0;
  for (;;) {
    while (at < sql.length && " \t\n\f\r(".includes(sql.charAt(at))) at += 1;
    if (sql.startsWith("--", at) || (engine === "mysql" && sql[at] === "#")) {
      const end = sql.indexOf("\n", at);
      if (end < 0) return undefined;
      at = end + 1;
    } else if (sql.startsWith("/*", at)) {
      if (sql.startsWith("!", at + 2) || sql.startsWith("M!", at + 2)) return undefined;
      const end = afterComment(engine, sql, at + 2);
      if (end === null) return undefined;
      at = end;
    } else return /^[A-Za-z]*/.exec(sql.slice(at, at + 20))?.[0];
  }
}

/** Where a comment already opened ends. They nest in PostgreSQL, not in MySQL. */
function afterComment(engine: SqlEngine, sql: string, from: number): number | null {
  let at = from;
  for (let depth = 1; depth > 0;) {
    const end = sql.indexOf("*/", at);
    if (end < 0) return null;
    const open = sql.indexOf("/*", at);
    if (engine === "postgres" && open >= 0 && open < end) {
      depth += 1;
      at = open + 2;
    } else {
      depth -= 1;
      at = end + 2;
    }
  }
  return at;
}
