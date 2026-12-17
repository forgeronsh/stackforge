import { readFileSync } from "node:fs";

import { migrationSql } from "@stackforge/sdk";
import { expect, test } from "vitest";

import { notifications } from "./notifications.table.ts";

test("the migration of the inbox module is up to date with its table", () => {
  const path = new URL("../../../../migrations/20261217150000_inbox.sql", import.meta.url);
  expect(readFileSync(path, "utf8")).toBe(migrationSql([notifications]));
});
