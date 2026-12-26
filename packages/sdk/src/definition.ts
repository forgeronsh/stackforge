import type { z } from "zod";

/**
 * Every call of the SDK returns an object that carries what it declares under this key. The
 * build worker and the runtime read it to find the definitions of an app; `Symbol.for` keeps it
 * the same symbol when a bundle holds two copies of the SDK, where `instanceof` would fail.
 */
export const DEFINITION: unique symbol = Symbol.for("stackforge.definition") as never;

export type DefinitionKind =
  | "app"
  | "module"
  | "action"
  | "query"
  | "job"
  | "schedule"
  | "workflow"
  | "compute"
  | "handler"
  | "webhook"
  | "mail"
  | "event"
  | "message"
  | "page"
  | "route"
  | "view"
  | "screen"
  | "table"
  | "entity"
  | "value_object"
  | "setting"
  | "flag"
  | "policy"
  | "service"
  | "public_api"
  | "bridge"
  | "bridge_handler"
  | "consume";

/** What a definition declares, as the build worker and the runtime read it. */
export interface DefinitionInfo {
  kind: DefinitionKind;
  name: string;
  /** Known from the name for actions and queries (`deals.move`); from the folder for the rest. */
  module?: string;
  /** The literal options as written, without the schemas. */
  options: Readonly<Record<string, unknown>>;
  /** The Zod schemas the definition runs with, unconverted: input, output, row, payload, params, schema. */
  schemas: Readonly<Record<string, z.ZodType>>;
}

export interface Branded {
  readonly [DEFINITION]: DefinitionInfo;
}

/** Puts the definition key on `target` (not enumerable, so it never leaks into JSON). */
export function brand<T extends object>(
  target: T,
  info: Omit<DefinitionInfo, "options"> & { options: object },
): T & Branded {
  // A frozen declaration is copied, branded, then frozen again.
  const frozen = Object.isFrozen(target);
  const out = frozen
    ? (Object.assign(Object.create(Object.getPrototypeOf(target)), target) as T)
    : target;
  Object.defineProperty(out, DEFINITION, {
    value: Object.freeze({
      ...info,
      options: Object.freeze({ ...info.options }),
      schemas: Object.freeze({ ...info.schemas }),
    }),
    enumerable: false,
  });
  return (frozen ? Object.freeze(out) : out) as T & Branded;
}

/** The definition `value` carries, or undefined when it is not an SDK declaration. */
export function definitionOf(value: unknown): DefinitionInfo | undefined {
  if ((typeof value !== "object" && typeof value !== "function") || value === null)
    return undefined;
  const info = (value as Partial<Branded>)[DEFINITION];
  return info !== undefined && typeof info === "object" ? info : undefined;
}

/** The definitions among the exports of a module namespace (`import * as m from "..."`). */
export function definitionsIn(namespace: Record<string, unknown>): Branded[] {
  return Object.values(namespace).filter((v): v is Branded => definitionOf(v) !== undefined);
}

/** Splits `options` into the literal part and the schemas named in `schemaKeys`. */
export function splitOptions(
  options: Record<string, unknown>,
  schemaKeys: readonly string[],
): { literal: Record<string, unknown>; schemas: Record<string, z.ZodType> } {
  const literal: Record<string, unknown> = {};
  const schemas: Record<string, z.ZodType> = {};
  for (const [key, value] of Object.entries(options)) {
    if (schemaKeys.includes(key) && value !== undefined) schemas[key] = value as z.ZodType;
    else literal[key] = value;
  }
  return { literal, schemas };
}

/** `30s`, `10m`, `6h`, `7d`, `2w`, or milliseconds. */
export type Duration = number | `${number}${"s" | "m" | "h" | "d" | "w"}`;
