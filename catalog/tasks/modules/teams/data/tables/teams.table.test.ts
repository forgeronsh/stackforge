import { readFileSync } from "node:fs";

import { migrationSql } from "@stackforge/sdk";
import { expect, test } from "vitest";

import { labels } from "./labels.table.ts";
import { statuses } from "./statuses.table.ts";
import { teams } from "./teams.table.ts";

test("the migration of the teams module is up to date with its tables", () => {
  const path = new URL("../../../../migrations/20261217130000_teams.sql", import.meta.url);
  expect(readFileSync(path, "utf8")).toBe(migrationSql([teams, statuses, labels]));
});
