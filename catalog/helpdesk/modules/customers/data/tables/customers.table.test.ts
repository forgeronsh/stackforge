import { readFileSync } from "node:fs";

import { migrationSql } from "@stackforge/sdk";
import { expect, test } from "vitest";

import { contacts } from "./contacts.table.ts";
import { customers } from "./customers.table.ts";

test("the migration of the customers module is up to date with its tables", () => {
  const path = new URL("../../../../migrations/20261225020100_customers.sql", import.meta.url);
  expect(readFileSync(path, "utf8")).toBe(migrationSql([customers, contacts]));
});
