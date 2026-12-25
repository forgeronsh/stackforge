import { readFileSync } from "node:fs";

import { migrationSql } from "@stackforge/sdk";
import { expect, test } from "vitest";

import { settings } from "./settings.table.ts";
import { stages } from "./stages.table.ts";
import { targets } from "./targets.table.ts";

test("the migration of the pipeline is up to date with its tables", () => {
  const path = new URL("../../../../migrations/20261225100000_pipeline.sql", import.meta.url);
  expect(readFileSync(path, "utf8")).toBe(migrationSql([stages, settings, targets]));
});
