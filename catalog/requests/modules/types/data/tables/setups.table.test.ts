import { readFileSync } from "node:fs";

import { migrationSql } from "@stackforge/sdk";
import { expect, test } from "vitest";

import { request_types } from "./request-types.table.ts";
import { setups } from "./setups.table.ts";

test("the migration of the types module is up to date with its tables", () => {
  const path = new URL("../../../../migrations/20261225100000_types.sql", import.meta.url);
  expect(readFileSync(path, "utf8")).toBe(migrationSql([request_types, setups]));
});
