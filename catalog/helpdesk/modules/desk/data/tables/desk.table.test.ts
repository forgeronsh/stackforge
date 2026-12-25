import { readFileSync } from "node:fs";

import { migrationSql } from "@stackforge/sdk";
import { expect, test } from "vitest";

import { inboxes } from "./inboxes.table.ts";
import { labels } from "./labels.table.ts";
import { replies } from "./replies.table.ts";
import { rules } from "./rules.table.ts";
import { times } from "./times.table.ts";

test("the migration of the desk module is up to date with its tables", () => {
  const path = new URL("../../../../migrations/20261225020000_desk.sql", import.meta.url);
  expect(readFileSync(path, "utf8")).toBe(migrationSql([inboxes, labels, replies, rules, times]));
});
