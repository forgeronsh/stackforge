import { readFileSync } from "node:fs";

import type { GivenSetting } from "@stackforge/contracts/host-api";
import type { SettingChange } from "@stackforge/contracts/settings";
import { SETTING_SCHEMA, SettingStore, type DeclaredSettings } from "@stackforge/host-core";
import { expect, it } from "vitest";

import { memorySqlite } from "./index.ts";

interface Case {
  app: string;
  teams: string[];
  people: string[];
  now: number;
  by: string;
  declared: DeclaredSettings;
  before: DeclaredSettings;
  /** A later version, which takes less. */
  after: DeclaredSettings;
  /** What an admin is asked before that version installs. */
  lost: string[];
  steps: {
    declared?: "before";
    change?: SettingChange;
    refused?: string;
    changed?: boolean;
    given?: GivenSetting[];
  }[];
}

it("changes what was given as fixtures/settings/changes.json says", () => {
  const url = new URL("../../../fixtures/settings/changes.json", import.meta.url);
  const c = JSON.parse(readFileSync(url, "utf8")) as Case;
  const sql = memorySqlite();
  sql.exec(SETTING_SCHEMA);
  const store = new SettingStore(sql);
  const known = (kind: "team" | "person", id: string) =>
    (kind === "team" ? c.teams : c.people).includes(id);
  const outcome = ({ change, declared, given }: Case["steps"][number]) => {
    let made: { changed?: boolean; refused?: string } = {};
    if (change !== undefined) {
      try {
        const by = { declared: declared === "before" ? c.before : c.declared, known };
        const changed = store.change(c.app, change, { ...by, called: c.app, by: c.by, now: c.now });
        made = { changed };
      } catch (error) {
        const { message } = error as Error;
        made = { refused: message.replace(/(does not take this value): .+/, "$1") };
      }
    }
    return { ...made, ...(given === undefined ? {} : { given: store.given(c.app) }) };
  };
  expect(c.steps.map(outcome)).toEqual(
    c.steps.map(({ change, refused, changed = true, given }) => ({
      ...(change === undefined ? {} : refused === undefined ? { changed } : { refused }),
      ...(given === undefined ? {} : { given }),
    })),
  );
  const view = store.view(c.app, c.declared);
  expect(view.settings.map((s) => [s.name, s.values.map((v) => v.to)])).toEqual([
    ["approval.above", ["team:finance", "team:sales"]],
    ["erp.id", ["everyone"]],
    ["theme", ["person:per_lea"]],
  ]);
  expect(view.flags[0]!.values[0]).toEqual({
    to: "everyone",
    value: true,
    percent: 20,
    updated_at: "2026-12-25T09:00:00.000Z",
    updated_by: "per_ada",
  });
  expect(store.view(c.app, c.before).settings[0]!.values.map((v) => v.value)).toEqual([300]);
  expect(store.view(c.app, c.after).settings[0]!.values.map((v) => [v.value, v.problem])).toEqual([
    [200, undefined],
    [350, expect.stringContaining("300")],
  ]);
  expect(store.lost(c.app, c.declared, c.after)).toEqual(c.lost);
  // Renamed, nothing is lost.
  expect(store.lost(c.app, c.before, c.declared)).toEqual([]);
  store.forget(c.app);
  expect(store.given(c.app)).toEqual([]);
});
