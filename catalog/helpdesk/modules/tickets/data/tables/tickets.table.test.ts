import { readFileSync } from "node:fs";

import { migrationSql } from "@stackforge/sdk";
import { expect, test } from "vitest";

import { changes } from "./changes.table.ts";
import { messages } from "./messages.table.ts";
import { readings } from "./readings.table.ts";
import { tickets } from "./tickets.table.ts";

test("the migration of the tickets module is up to date with its tables", () => {
  const path = new URL("../../../../migrations/20261225020200_tickets.sql", import.meta.url);
  expect(readFileSync(path, "utf8")).toBe(migrationSql([tickets, messages, readings, changes]));
});
