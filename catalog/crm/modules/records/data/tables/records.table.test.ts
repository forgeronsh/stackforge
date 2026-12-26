import { readFileSync } from "node:fs";

import { migrationSql } from "@stackforge/sdk";
import { expect, test } from "vitest";

import { activity } from "./activity.table.ts";
import { companies } from "./companies.table.ts";
import { deals } from "./deals.table.ts";
import { issues } from "./issues.table.ts";
import { people } from "./people.table.ts";
import { steps } from "./steps.table.ts";

test("the migration of the records is up to date with their tables", () => {
  const path = new URL("../../../../migrations/20261225100100_records.sql", import.meta.url);
  expect(readFileSync(path, "utf8")).toBe(
    migrationSql([companies, people, deals, steps, activity, issues]),
  );
});
