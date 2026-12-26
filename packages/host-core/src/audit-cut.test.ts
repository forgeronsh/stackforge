import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import type { AuditEvent } from "@stackforge/contracts/host-api";
import { expect, it } from "vitest";

import { cutAudit } from "./audit-cut.ts";
import type { SqlCell, SqlDriver } from "./driver.ts";

const { log, steps, left } = JSON.parse(
  readFileSync(new URL("../../../fixtures/audit/cut.json", import.meta.url), "utf8"),
) as {
  log: AuditEvent[];
  steps: { days: number; now: string; count: boolean; gives: number }[];
  left: AuditEvent[];
};

it("cuts the audit log as sf-host does", () => {
  const db = new DatabaseSync(":memory:");
  const driver: SqlDriver = {
    exec: (sql, params = []) => {
      const statement = db.prepare(sql);
      statement.setReturnArrays(true);
      const rows = statement.all(...(params as never[]));
      return { columns: [], rows: rows as unknown as SqlCell[][] };
    },
    transaction: (body) => body(),
  };
  driver.exec("CREATE TABLE sf_audit (seq INTEGER PRIMARY KEY, hash TEXT, event TEXT)");
  expect(cutAudit(driver, "sf_audit", { days: 30, now: "2026-12-25T00:00:00Z" })).toBe(0);
  for (const event of log)
    driver.exec("INSERT INTO sf_audit (seq, hash, event) VALUES (?, ?, ?)", [
      event.seq,
      event.hash,
      JSON.stringify(event),
    ]);
  expect(steps.map((step) => cutAudit(driver, "sf_audit", step))).toEqual(
    steps.map((step) => step.gives),
  );
  const { rows } = driver.exec("SELECT event FROM sf_audit ORDER BY seq");
  expect(rows.map(([event]) => JSON.parse(String(event)))).toEqual(left);
});
