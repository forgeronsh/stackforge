import { readFileSync } from "node:fs";

import { migrationSql } from "@stackforge/sdk";
import { expect, test } from "vitest";

import { recurrences } from "./recurrences.table.ts";
import { templates } from "./templates.table.ts";

test("the migration of templates and recurring issues is up to date with their tables", () => {
  const path = new URL("../../../../migrations/20261217180000_templates.sql", import.meta.url);
  expect(readFileSync(path, "utf8")).toBe(migrationSql([templates, recurrences]));
});
