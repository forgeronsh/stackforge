// The statements an app may not run, as host-core reads them before SQLite does.
import { AppDatabase } from "@stackforge/host-core";
import { describe, expect, it } from "vitest";

import { memorySqlite } from "./sqlite.ts";

const T = Date.parse("2026-12-17T09:00:00Z");

describe("the statements of an app", () => {
  const sql = memorySqlite();
  sql.exec("CREATE TABLE t (v TEXT)");
  const db = new AppDatabase(sql);
  const run = (text: string, params: string[] = []) =>
    db.batch({ statements: [{ sql: text, params }] }, T);

  it("never change the schema, wherever the word stands", () => {
    for (const text of [
      "DROP TABLE t",
      "/* a */ DROP TABLE t",
      "-- a\nDROP TABLE t",
      "/* a */ -- b\n /* c */ PRAGMA table_list",
      "SELECT 1; DROP TABLE t",
      "; DROP TABLE t",
      "SELECT ';' ; /* ' */ DROP TABLE t",
      "SELECT '--' ; DROP TABLE t",
    ])
      expect(() => run(text)).toThrow("changes the schema");
  });

  it("keep their comments and their text", () => {
    run("INSERT INTO t (v) VALUES ('a; DROP TABLE t')");
    run('/* add */ INSERT INTO t ("v") VALUES (?) -- ; drop', ["b"]);
    run("INSERT INTO t (v) VALUES ('it''s; create') ;");
    expect(sql.exec("SELECT v FROM t").rows).toEqual([
      ["a; DROP TABLE t"],
      ["b"],
      ["it's; create"],
    ]);
  });
});
