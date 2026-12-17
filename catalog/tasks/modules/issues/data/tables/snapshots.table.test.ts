import { readFileSync } from "node:fs";

import { migrationSql } from "@stackforge/sdk";
import { expect, test } from "vitest";

import { snapshots } from "./snapshots.table.ts";

test("the migration of the cycle snapshots is up to date with the table", () => {
  const path = new URL("../../../../migrations/20261217160100_snapshots.sql", import.meta.url);
  expect(readFileSync(path, "utf8")).toBe(migrationSql([snapshots]));
});
