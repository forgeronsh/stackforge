import { readFileSync } from "node:fs";

import { migrationSql } from "@stackforge/sdk";
import { expect, test } from "vitest";

import { cycles } from "./cycles.table.ts";
import { initiatives } from "./initiatives.table.ts";
import { milestones } from "./milestones.table.ts";
import { projects } from "./projects.table.ts";
import { updates } from "./updates.table.ts";

test("the migration of the planning module is up to date with its tables", () => {
  const path = new URL("../../../../migrations/20261217160000_planning.sql", import.meta.url);
  expect(readFileSync(path, "utf8")).toBe(
    migrationSql([cycles, projects, milestones, updates, initiatives]),
  );
});
