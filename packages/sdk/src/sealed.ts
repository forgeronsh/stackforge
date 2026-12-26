import { z } from "zod";

import type { DataRequest } from "./app.ts";
import { shapeOf, unwrap } from "./runtime/codec.ts";

/** What a row holds of an Enclave field: what may be shown, and the closed value. */
export interface Sealed<T = unknown> {
  /** `•••• 4521`, or `••••` when the field shows nothing of its value. */
  readonly masked: string;
  readonly sealed: string;
  /** Type only: what it opens to. */
  readonly __open?: T;
}

/** How to read the value of a field, and what of it may be shown. */
export interface SealedField {
  readonly value: z.ZodType;
  readonly show: "last4" | undefined;
}

/** By the schema of `sealed` in the field: it stays the same under `.nullable()` or `.describe()`. */
const fields = new WeakMap<z.ZodType, SealedField>();

/**
 * A field whose value the host closes with a key that only it has: `iban: sealed(z.string(), {
 * show: "last4" })`. The row, its history, its exports and its backups hold `{ masked, sealed }`.
 * `ctx.enclave.seal` closes a value and `ctx.enclave.open` opens it, for a person who says why.
 * app.ts names the field in `data`, and an owner of the Organization agrees to it.
 */
export function sealed<S extends z.ZodType>(
  value: S,
  options: { show?: "last4" } = {},
): z.ZodType<Sealed<z.output<S>>> {
  const closed = z.string().startsWith("sfe1.");
  fields.set(closed, { value, show: options.show });
  return z.strictObject({ masked: z.string(), sealed: closed }) as never;
}

/** What `sealed` said of a field; undefined for any other field. */
export function sealedField(schema: z.ZodType | undefined): SealedField | undefined {
  const closed = schema === undefined ? undefined : shapeOf(unwrap(schema).core)?.["sealed"];
  return closed === undefined ? undefined : fields.get(closed);
}

/** What may be shown of a value: its last four characters, when most of it stays hidden. */
export function mask(value: unknown, { show }: SealedField): string {
  const text = typeof value === "string" ? value.replaceAll(/\s/g, "") : "";
  return show === "last4" && text.length >= 8 ? `•••• ${text.slice(-4)}` : "••••";
}

interface Table {
  readonly name: string;
  readonly row: z.ZodType;
  readonly search: object;
  readonly people: object;
}

/** The sealed fields of the tables are those that `data` of app.ts asks for, no more, no less. */
export function checkSealed(
  tables: ReadonlyMap<string, Table>,
  data: readonly DataRequest[] = [],
): void {
  const asked = new Set(data.flatMap((one) => one.fields));
  for (const table of tables.values()) {
    for (const [field, schema] of Object.entries(shapeOf(table.row) ?? {})) {
      if (sealedField(schema) === undefined) continue;
      const name = `${table.name}.${field}`;
      if (!asked.delete(name))
        throw new TypeError(
          `\`${name}\` is sealed: name it in \`data\` of app.ts, with why the app needs it.`,
        );
      if (Object.hasOwn(table.search, field) || Object.hasOwn(table.people, field))
        throw new TypeError(
          `\`${name}\` is sealed: the database cannot search in it, nor find a person there.`,
        );
    }
  }
  const [other] = asked;
  if (other !== undefined)
    throw new TypeError(
      `\`data\` of app.ts names \`${other}\`, which is no field declared with \`sealed()\`.`,
    );
}
