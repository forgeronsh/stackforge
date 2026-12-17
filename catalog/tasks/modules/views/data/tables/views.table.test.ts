import { readFileSync } from "node:fs";

import { migrationSql } from "@stackforge/sdk";
import { expect, test } from "vitest";

import { favorites } from "./favorites.table.ts";
import { views } from "./views.table.ts";

test("the migration of the views module is up to date with its tables", () => {
  const path = new URL("../../../../migrations/20261217170000_views.sql", import.meta.url);
  expect(readFileSync(path, "utf8")).toBe(migrationSql([views, favorites]));
});
