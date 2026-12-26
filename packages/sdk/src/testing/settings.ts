import type { GivenSetting } from "@stackforge/contracts/host-api";
import type { z } from "zod";

import { toJson } from "../runtime/codec.ts";
import type { Registry } from "../runtime/registry.ts";
import type { FlagDefinition, SettingDefinition } from "../setting.ts";

/** Whom a value is for; absent, everyone. A team, or a person, of the test's `people`. */
export type For = { team: string } | { person: string };

const subjectOf = (whom: For | undefined) =>
  whom === undefined ? "everyone" : "team" in whom ? `team:${whom.team}` : `person:${whom.person}`;

/** What an admin gave to the settings and flags of the app under test. */
export class TestSettings {
  readonly values: GivenSetting[] = [];
  readonly #registry: Registry;

  constructor(
    registry: Registry,
    settings: Record<string, unknown> = {},
    flags: Record<string, boolean> = {},
  ) {
    this.#registry = registry;
    for (const [name, value] of Object.entries(settings)) this.set({ name }, value);
    for (const [name, on] of Object.entries(flags)) this.turn({ name }, on);
  }

  #give(given: GivenSetting) {
    const at = this.values.findIndex((v) => v.name === given.name && v.to === given.to);
    if (at === -1) this.values.push(given);
    else this.values[at] = given;
  }

  /** Refused as Administration refuses it: an app never starts on a value its schema does not take. */
  set({ name }: { name: string }, value: unknown, whom?: For): void {
    const found = this.#registry.settings.get(name);
    if (found === undefined)
      throw new TypeError(`No setting \`${name}\` is mounted in this testApp.`);
    const { schema, scope = "instance" } = found.options;
    if (whom !== undefined && scope !== "person" && !(scope === "team" && "team" in whom))
      throw new TypeError(`The setting \`${name}\` has the scope \`${scope}\`.`);
    schema.parse(value);
    this.#give({ name, to: subjectOf(whom), value: toJson(value) as GivenSetting["value"] });
  }

  turn({ name }: { name: string }, on: boolean, whom?: For | { percent: number }): void {
    if (!this.#registry.flags.has(name))
      throw new TypeError(`No flag \`${name}\` is mounted in this testApp.`);
    if (whom !== undefined && "percent" in whom)
      this.#give({ name, to: "everyone", value: on, percent: whom.percent });
    else this.#give({ name, to: subjectOf(whom), value: on });
  }
}

/** `t.settings` and `t.flags`. */
export interface TestSettingsOf {
  /** Gives a value, as an admin does while the app runs: `t.settings.set(approvalAbove, 200, { team: "finance" })`. */
  set<S extends z.ZodType>(setting: SettingDefinition<S>, value: z.input<S>, whom?: For): void;
}
export interface TestFlagsOf {
  /** `t.flags.turn(newEditor, true, { team: "pilot" })`, or `{ percent: 20 }`. */
  turn(flag: FlagDefinition, on: boolean, whom?: For | { percent: number }): void;
}
