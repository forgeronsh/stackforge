import { readFileSync } from "node:fs";

import { migrationSql } from "@stackforge/sdk";
import { expect, test } from "vitest";

import { comments } from "./comments.table.ts";
import { history } from "./history.table.ts";
import { identifiers } from "./identifiers.table.ts";
import { relations } from "./relations.table.ts";
import { issues } from "./issues.table.ts";

test("the migration of the issues module is up to date with its tables", () => {
  const path = new URL("../../../../migrations/20261217140000_issues.sql", import.meta.url);
  expect(readFileSync(path, "utf8")).toBe(
    migrationSql([issues, identifiers, relations, comments, history]),
  );
});
