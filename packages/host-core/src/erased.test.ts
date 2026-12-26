import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { expect, it } from "vitest";

import type { SqlCell, SqlDriver } from "./driver.ts";
import { ERASED_TABLES, eraseAgain, type Erased } from "./erased.ts";

const replay = JSON.parse(
  readFileSync(new URL("../../../fixtures/erased/replay.json", import.meta.url), "utf8"),
) as {
  tables: string[];
  history: string[];
  copy: string[];
  erased: Erased[];
  again: number;
  left: Record<string, SqlCell[][]>;
  past: SqlCell[][];
};

it("leaves a copy put back as sf-install leaves it", () => {
  const db = new DatabaseSync(":memory:");
  const exec: SqlDriver["exec"] = (sql, params = []) => {
    const statement = db.prepare(sql);
    statement.setReturnArrays(true);
    const rows = statement.all(...(params as never[])) as unknown as SqlCell[][];
    return { columns: [], rows };
  };
  const driver: SqlDriver = { exec, transaction: (body) => body() };
  for (const sql of [
    ...ERASED_TABLES,
    `CREATE TABLE _sf_history ("table" TEXT, row TEXT, by TEXT, changes TEXT)`,
    "CREATE TABLE _sf_history_now (one INTEGER, at TEXT, by TEXT)",
    "INSERT INTO _sf_history_now VALUES (1, '', 'per_ada')",
    ...replay.tables,
  ])
    exec(sql);
  for (const table of replay.history)
    for (const [event, row] of [
      ["INSERT", "NEW"],
      ["UPDATE", "NEW"],
      ["DELETE", "OLD"],
    ])
      exec(
        `CREATE TRIGGER "${event}_${table}" AFTER ${event} ON ${table} BEGIN
           INSERT INTO _sf_history SELECT '${table}', ${row}.id, by, json_array(${row}.id, by)
             FROM _sf_history_now; END`,
      );
  for (const sql of replay.copy) exec(sql);
  exec("BEGIN");
  expect(eraseAgain(driver, replay.erased)).toBe(replay.again);
  exec("COMMIT");
  expect(eraseAgain(driver, replay.erased)).toBe(0);
  for (const [table, left] of Object.entries(replay.left))
    expect([table, exec(`SELECT * FROM ${table} ORDER BY 1, 2`).rows]).toEqual([table, left]);
  expect(
    exec(`SELECT "table", row, by, changes FROM _sf_history ORDER BY 1, 2, rowid`).rows,
  ).toEqual(replay.past);
});
