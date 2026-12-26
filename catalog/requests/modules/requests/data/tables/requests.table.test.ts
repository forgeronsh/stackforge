import { readFileSync } from "node:fs";

import { migrationSql } from "@stackforge/sdk";
import { expect, test } from "vitest";

import { notes } from "./notes.table.ts";
import { requests } from "./requests.table.ts";

test("the migration of the requests module is up to date with its tables", () => {
  const path = new URL("../../../../migrations/20261225100100_requests.sql", import.meta.url);
  expect(readFileSync(path, "utf8")).toBe(migrationSql([requests, notes]));
});
