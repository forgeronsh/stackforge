import { readFileSync } from "node:fs";

import { migrationSql } from "@stackforge/sdk";
import { expect, test } from "vitest";

import { listed } from "./listed.table.ts";
import { lists } from "./lists.table.ts";
import { views } from "./views.table.ts";

test("the migration of the lists is up to date with their tables", () => {
  const path = new URL("../../../../migrations/20261225100200_lists.sql", import.meta.url);
  expect(readFileSync(path, "utf8")).toBe(migrationSql([lists, listed, views]));
});
