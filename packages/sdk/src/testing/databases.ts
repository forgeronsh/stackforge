/** The databases of an app under test: the test answers each statement itself. */
import type { DatabaseQuery, SqlAnswer } from "@stackforge/host-core";
import { hostError } from "@stackforge/contracts/host-api";
import { checkStatement, Failure } from "@stackforge/host-core";

import type { SqlExecution } from "../context.ts";
import { sqlParam } from "../runtime/connectors.ts";
import { fromBase64 } from "../runtime/base64.ts";

type Rows = readonly Record<string, unknown>[];
type Reply = Rows | number | SqlExecution;

/** Rows, as a database gives them, or how many a statement changed. Throw to refuse. */
export type TestDatabase = (sql: string, params: readonly unknown[]) => Reply | Promise<Reply>;

/** Where the connector `name` leads: that is how its statements are told apart. */
export const testDatabaseUrl = (type: string, name: string) => `${type}://database.test/${name}`;

/** A value as the test reads it, out of the form the host takes. */
function plain(value: DatabaseQuery["params"][number]): unknown {
  if (value === null || typeof value !== "object") return value;
  if ("$json" in value) return value.$json;
  return "$date" in value ? new Date(value.$date) : fromBase64(value.$blob);
}

/** A value as a database gives it: an instant is text, a list or an object is JSON. */
function given(value: unknown): unknown {
  const sent = sqlParam(value as Parameters<typeof sqlParam>[0]) as Record<string, unknown> | null;
  if (sent === null || typeof sent !== "object" || "$blob" in sent) return sent;
  return "$date" in sent ? sent["$date"] : sent["$json"];
}

export const testDatabases =
  (databases: Readonly<Record<string, TestDatabase>>) =>
  async ({ engine, database, sql, params, write }: DatabaseQuery): Promise<SqlAnswer> => {
    checkStatement(engine, sql, write);
    const answer = databases[database];
    if (answer === undefined)
      throw new Failure(
        hostError(
          "unavailable",
          `No answer is prepared: add \`${database}\` to \`databases\` in testApp.`,
        ),
      );
    const reply = await answer(sql, params.map(plain));
    if (typeof reply === "number" || "affected" in reply) {
      const { affected, insertId } =
        typeof reply === "number" ? { affected: reply, insertId: null } : reply;
      return { columns: [], rows: [], affected, inserted: insertId };
    }
    const columns = Object.keys(reply[0] ?? {});
    return {
      columns,
      rows: reply.map((row) => columns.map((column) => given(row[column]))),
      affected: reply.length,
      inserted: null,
    };
  };
