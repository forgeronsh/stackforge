import { readFileSync } from "node:fs";

import { expect, test } from "vitest";

import { holdTriggers } from "./holds.ts";

test("the triggers of a hold are those of the fixture, which the Rust host makes too", () => {
  const file = new URL("../../../fixtures/holds/triggers.json", import.meta.url);
  const cases = JSON.parse(readFileSync(file, "utf8")) as {
    table: string;
    columns: string[];
    triggers: Record<string, string>;
  }[];
  expect(cases.length).toBeGreaterThan(0);
  expect(cases.map(({ table, columns }) => holdTriggers(table, columns))).toEqual(
    cases.map((c) => c.triggers),
  );
});
