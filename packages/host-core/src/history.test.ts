import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { historyTriggers } from "./history.ts";

const cases = JSON.parse(
  readFileSync(new URL("../../../fixtures/history/triggers.json", import.meta.url), "utf8"),
) as { table: string; columns: string[]; except: string[]; triggers: Record<string, string> }[];

describe("the triggers of a history", () => {
  it.each(cases)("of $table are those of sf-host", ({ table, columns, except, triggers }) => {
    expect(historyTriggers(table, columns, except)).toEqual(triggers);
  });
});
