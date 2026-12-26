import { readFileSync } from "node:fs";

import { migrationSql } from "@stackforge/sdk";
import { expect, test } from "vitest";

import { reservations } from "./reservations.table.ts";

test("the migration is up to date with the table", () => {
  const path = new URL("../../../../migrations/20261225020000_reservations.sql", import.meta.url);
  expect(readFileSync(path, "utf8")).toBe(migrationSql([reservations]));
});
