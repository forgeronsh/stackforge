import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { expect, it } from "vitest";

import type { SqlCell, SqlDriver } from "./driver.ts";
import {
  keepRetention,
  putRetention,
  RETAIN_TABLES,
  type RetainRules,
  type Retention,
  retentionOf,
  savedRetention,
  setRetention,
} from "./retention.ts";

const { now, tables, steps } = JSON.parse(
  readFileSync(new URL("../../../fixtures/retention/rules.json", import.meta.url), "utf8"),
) as {
  now: string;
  tables: string[];
  steps: {
    keep?: RetainRules;
    set?: [table: string, days: number | null | "declared", sure: boolean];
    gives?: number | null;
    view?: Retention[];
  }[];
};

function open(): SqlDriver {
  const db = new DatabaseSync(":memory:");
  return {
    exec: (sql, params = []) => {
      const statement = db.prepare(sql);
      statement.setReturnArrays(true);
      return {
        columns: [],
        rows: statement.all(...(params as never[])) as unknown as SqlCell[][],
      };
    },
    transaction: (body) => body(),
  };
}

it("says how long tables keep their rows as sf-host does", () => {
  const driver = open();
  const at = Date.parse(now);
  for (const sql of [...RETAIN_TABLES, ...tables]) driver.exec(sql);
  const told = steps.map(({ keep, set, gives, view }) => {
    if (keep !== undefined) keepRetention(driver, keep);
    const [table = "", days = null, sure = false] = set ?? [];
    return {
      gives: set === undefined ? gives : setRetention(driver, table, days, { now: at, sure }),
      view: view === undefined ? view : retentionOf(driver, at),
    };
  });
  expect(told).toEqual(steps.map(({ gives, view }) => ({ gives, view })));
});

it("keeps what an admin chose when an older copy is put back", () => {
  const live = open();
  const older = open();
  for (const sql of [...RETAIN_TABLES, ...tables]) live.exec(sql);
  keepRetention(live, { logs: { days: 7 } });
  setRetention(live, "logs", null, { now: Date.parse(now), sure: false });
  expect(savedRetention(older)).toEqual([]);
  putRetention(older, savedRetention(live));
  expect(savedRetention(older)).toEqual([["logs", "createdAt", 7, null, 1]]);
});
