import type { GivenSetting } from "@stackforge/contracts/host-api";
import type { z } from "zod";

import type { Flags, Settings } from "../context.ts";
import { StackforgeError } from "../errors.ts";
import type { FlagDefinition, SettingDefinition, SettingScope } from "../setting.ts";
import { decode } from "./codec.ts";

/*
 * Which value of a setting or a flag counts for whoever calls. The host gives what was given for
 * them (`settings.read`); this says which one counts, once, for every runtime: the value of
 * everyone if it is locked, the person's own, that of their first team, that of everyone, then
 * the default of the code. A value the schema refuses is passed over and told in the logs, never
 * erased: the version that takes it, when an admin goes back to it, finds it again.
 */

type Given = z.infer<typeof GivenSetting>;

const REACH: Record<SettingScope, number> = { instance: 0, team: 1, person: 2 };
const reachOf = (to: string) => (to === "everyone" ? 0 : to.startsWith("team:") ? 1 : 2);

/** The values given to one setting, the one that counts first, as far as its scope lets them. */
function inOrder(given: readonly Given[], name: string, was: string | undefined, reach: number) {
  const under = (n: string) => given.filter((g) => g.name === n);
  const own = under(name);
  const found = own.length === 0 && was !== undefined ? under(was) : own;
  const locked = found.find((g) => g.to === "everyone" && g.locked === true);
  if (locked !== undefined) return [locked];
  // `sort` keeps the order of two teams: the host gives them in the order the admin chose.
  return found.filter((g) => reachOf(g.to) <= reach).sort((a, b) => reachOf(b.to) - reachOf(a.to));
}

/** Whether a flag opened to a part of the people is open to this one: always the same answer. */
async function drawn(app: string, flag: string, person: string, percent: number): Promise<boolean> {
  const text = new TextEncoder().encode(`${app}:${flag}:${person}`);
  const digest = new DataView(await crypto.subtle.digest("SHA-256", text));
  return digest.getUint32(0) % 10_000 < percent * 100;
}

/** The flags open to a part of the people, among those the values name, for `person`. */
async function draws(app: string, given: readonly Given[], person: string | null) {
  const open = new Map<string, boolean>();
  for (const { name, percent } of given)
    if (percent !== undefined)
      open.set(name, person !== null && (await drawn(app, name, person, percent)));
  return open;
}

export interface Known {
  readonly settings: Settings;
  readonly flags: Flags;
}

/** `ctx.settings` and `ctx.flags` over what the host gave, the same for the whole request. */
export async function settingsOf(
  app: string,
  given: readonly Given[],
  /** Whether the app declares it: a test that forgot to mount one is told. */
  declared: (name: string) => boolean,
  /** Who a part of the people may hold; null, nobody: a flag open to a part is off. */
  person: string | null,
  /** Told once for each setting of the request. */
  passedOver: (name: string, to: string, why: string) => void,
): Promise<Known> {
  const open = await draws(app, given, person);
  const read = new Map<string, unknown>();
  const once = <T>(name: string, find: () => T): T => {
    if (!declared(name))
      throw new StackforgeError("INTERNAL", `\`${name}\` is not among the definitions of the app.`);
    if (!read.has(name)) read.set(name, find());
    return read.get(name) as T;
  };
  const setting = ({ name, options }: SettingDefinition): unknown => {
    const { schema, scope = "instance", was } = options;
    for (const { value, to } of inOrder(given, name, was, REACH[scope])) {
      const taken = schema.safeParse(decode(value, schema, true));
      if (taken.success) return taken.data;
      const [issue] = taken.error.issues;
      const at = issue === undefined || issue.path.length === 0 ? "" : `${issue.path.join(".")}: `;
      passedOver(name, to, `${at}${issue?.message ?? "refused"}`);
    }
    if (options.required === true)
      throw new StackforgeError(
        "UNAVAILABLE",
        `The setting \`${name}\` has no value yet: an admin gives it in Administration.`,
      );
    return schema.parse(undefined);
  };
  const flag = ({ name, options }: FlagDefinition): boolean => {
    for (const { name: under, to, value, percent } of inOrder(
      given,
      name,
      options.was,
      REACH.person,
    )) {
      if (typeof value !== "boolean") passedOver(name, to, "not true or false");
      else return percent === undefined || !value ? value : (open.get(under) ?? false);
    }
    return options.default ?? false;
  };
  return Object.freeze({
    settings: Object.freeze({
      get: (definition: SettingDefinition) => once(definition.name, () => setting(definition)),
    }) as Settings,
    flags: Object.freeze({
      on: (definition: FlagDefinition) => once(definition.name, () => flag(definition)),
    }),
  });
}
