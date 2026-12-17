import { readFileSync } from "node:fs";

import { migrationSql } from "@stackforge/sdk";
import { expect, test } from "vitest";

import { greetings } from "./greetings.table.ts";

test("the migration is up to date with the table", () => {
  const path = new URL("../../../../migrations/20261217000000_greetings.sql", import.meta.url);
  expect(readFileSync(path, "utf8")).toBe(migrationSql([greetings]));
});
