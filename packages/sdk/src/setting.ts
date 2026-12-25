import { SettingName } from "@stackforge/contracts/host-api";
import type { z } from "zod";

import { brand, splitOptions, type Branded } from "./definition.ts";

/*
 * What an admin decides without a new version of the app. A setting is a choice that lasts (from
 * which amount a purchase is approved); a flag opens new code little by little, then goes away.
 * Neither is a secret (`secrets` of app.ts) nor a right (`access`, `policy`): whoever may read
 * the app's settings reads their values, and a flag that is off protects nothing.
 */

/** The closest a value may be given to a person: for all, for a team, or by each person. */
export type SettingScope = "instance" | "team" | "person";

export interface SettingOptions<S extends z.ZodType> {
  /** `approval.above`. */
  name: string;
  /** What the admin reads beside the field. */
  label: string;
  description?: string;
  /** By default `instance`: one value for everyone. */
  scope?: SettingScope;
  /**
   * What it may be, with its default: `z.number().min(0).default(500)`. What must change together
   * is one setting that holds an object, and so may have a rule between its fields.
   */
  schema: S;
  /** Where any default would be wrong: reading it fails until an admin gives a value. */
  required?: true;
  /** The name it had before: what was given under it still counts. */
  was?: string;
}

export type SettingDefinition<S extends z.ZodType = z.ZodType> = Branded & {
  readonly name: string;
  readonly options: Readonly<SettingOptions<S>>;
};

export interface FlagOptions {
  /** `new.editor`. */
  name: string;
  description: string;
  /** What the code does where nobody said anything: `false` unless said. */
  default?: boolean;
  /** The day the flag should be gone from the code: `2027-03-31`. */
  until?: string;
  /** The name it had before. */
  was?: string;
}

export type FlagDefinition = Branded & {
  readonly name: string;
  readonly options: Readonly<FlagOptions>;
};

function named(kind: string, name: string): string {
  if (SettingName.safeParse(name).success) return name;
  throw new TypeError(
    `The ${kind} \`${name}\` needs another name: words that start with a lower-case letter, with a dot in between, three at most.`,
  );
}

/** Something an admin chooses: `setting({ name, label, schema: z.number().default(500) })`. */
export function setting<S extends z.ZodType>(options: SettingOptions<S>): SettingDefinition<S> {
  const name = named("setting", options.name);
  if (options.was !== undefined) named("setting", options.was);
  const free = options.schema.safeParse(undefined).success;
  if (!free && options.required !== true)
    throw new TypeError(
      `The setting \`${name}\` has no default: end its schema with \`.default(...)\`, or write \`required: true\` if no value is safe before an admin gives one.`,
    );
  if (free && options.required === true)
    throw new TypeError(
      `The setting \`${name}\` is \`required\` and its schema takes no value for an answer: keep one of the two.`,
    );
  const { literal, schemas } = splitOptions({ ...options }, ["schema"]);
  return brand(Object.freeze({ name, options: Object.freeze({ ...options }) }), {
    kind: "setting",
    name,
    options: literal,
    schemas,
  });
}

/** New code opened to some, then to all, then for good: `flag({ name, description, until })`. */
export function flag(options: FlagOptions): FlagDefinition {
  const name = named("flag", options.name);
  if (options.was !== undefined) named("flag", options.was);
  return brand(Object.freeze({ name, options: Object.freeze({ ...options }) }), {
    kind: "flag",
    name,
    options,
    schemas: {},
  });
}
