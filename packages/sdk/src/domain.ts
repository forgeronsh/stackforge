import type { z } from "zod";

import { brand, type Branded } from "./definition.ts";

/*
 * The domain: value objects and entities are Zod schemas with a name and pure functions. They
 * stay schemas, so they compose (`amount: Amount` inside a `z.object`, `DealStage.optional()`),
 * and their name becomes the id of their schema in the manifest.
 */

type Fns<S extends z.ZodType> = Record<string, (value: z.output<S>, ...args: any[]) => unknown>;
type AnyFns = Record<string, (...args: any[]) => unknown>;

export type Named<S extends z.ZodType, F> = S &
  F &
  Branded & {
    readonly typeName: string;
    /** Validates, freezes and returns the value: a raw object is not yet one of these. */
    create(input: z.input<S>): Readonly<z.output<S>>;
  };

function named<S extends z.ZodType, F extends object>(
  kind: "value_object" | "entity",
  name: string,
  schema: S,
  fns: F,
): Named<S, F> {
  const copy = schema.clone() as S;
  for (const key of Object.keys(fns)) {
    if (key in copy) {
      throw new TypeError(
        `${name}.${key} hides a method of its schema: give the function another name.`,
      );
    }
  }
  const create = (input: z.input<S>) => Object.freeze(copy.parse(input)) as Readonly<z.output<S>>;
  Object.assign(copy, fns, { create, typeName: name });
  return brand(copy, { kind, name, options: { name }, schemas: { schema: copy } }) as Named<S, F>;
}

/** `export const Amount = vo("Amount", z.object({ ... }), { format: (a) => ... })` */
export function vo<S extends z.ZodType, F extends AnyFns = {}>(
  name: string,
  schema: S,
  fns: F & Fns<S> = {} as F & Fns<S>,
): Named<S, F> {
  return named("value_object", name, schema, fns);
}

/** `export const Deal = entity("Deal", z.object({ ... }), { move(deal, to, now) { ... } })` */
export function entity<S extends z.ZodType, F extends AnyFns = {}>(
  name: string,
  schema: S,
  fns: F & Fns<S> = {} as F & Fns<S>,
): Named<S, F> {
  return named("entity", name, schema, fns);
}
