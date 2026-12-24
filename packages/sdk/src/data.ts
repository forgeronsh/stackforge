import { z } from "zod";

import type { RowPage, Where } from "./context.ts";
import { brand, type Branded } from "./definition.ts";
import { elementOf, shapeOf, storageOf, typeOf, unwrap } from "./runtime/codec.ts";

/*
 * A table: its name, the schema of a row and its indexes. The framework adds `createdAt`,
 * `updatedAt` and `createdBy` to every row; one host serves one Organization, so no
 * organization column is needed. The migration SQL comes from the table (`tableSql`), and the
 * context gives each table under its name (`{ deals }`), as a TableRepo.
 */

export const FRAMEWORK_COLUMNS = ["createdAt", "updatedAt", "createdBy"] as const;

type RowSchema = z.ZodType<{ id: string }>;

export interface TableOptions<S extends RowSchema> {
  description?: string;
  row: S;
  indexes?: string[][];
  /**
   * Fields that no two rows share: `[["email"], ["teamId", "key"]]`. The database refuses the
   * second row, with CONFLICT. As in SQL, rows where one of the fields is null never clash.
   */
  unique?: (keyof z.output<S> & string)[][];
}

export type TableDefinition<S extends RowSchema = RowSchema> = Branded & {
  readonly name: string;
  readonly row: S;
  readonly indexes: readonly (readonly string[])[];
  readonly unique: readonly (readonly string[])[];
  /**
   * The schema of a filter on these fields, for the input of a query: a page, Claude or a saved
   * view then sends what `where` takes. `input: z.object({ filter: deals.filter(["stage"]) })`.
   */
  filter(
    fields: readonly ((keyof z.output<S> | "createdAt" | "updatedAt" | "createdBy") & string)[],
  ): z.ZodType<Where<z.output<S>>>;
  /** The schema of what `page` gives, for the output of a query. */
  pageOf(): z.ZodType<RowPage<z.output<S>>>;
  /** Type only: the row this table holds. */
  readonly __row?: z.output<S>;
};

/**
 * `export const deals = table("deals", { description, row: Deal, indexes: [["stage"]] })`, and
 * `unique: [["reference"]]` for what no two rows may share.
 */
export function table<S extends RowSchema>(
  name: string,
  options: TableOptions<S>,
): TableDefinition<S> {
  const { row, ...literal } = options;
  const { indexes = [], unique = [] } = options;
  const schemas = {
    filter: (fields: readonly string[]) => filterSchema(name, row, fields) as never,
    pageOf: () => z.object({ rows: z.array(row), next: z.string().nullable() }) as never,
  };
  return brand(Object.freeze({ name, row, indexes, unique, ...schemas }), {
    kind: "table",
    name,
    options: { name, ...literal },
    schemas: { row },
  });
}

/** A moment, or a day, as JSON carries it. */
const When = z.union([z.iso.datetime({ offset: true }), z.iso.date()]);

function filterSchema(table: string, row: z.ZodType, fields: readonly string[]): z.ZodType {
  const shape = shapeOf(row) ?? {};
  const base = z.strictObject(
    Object.fromEntries(
      fields.map((name) => {
        const schema = shape[name] ?? FRAMEWORK_SCHEMAS[name];
        if (schema === undefined) {
          throw new TypeError(
            `The filter of \`${table}\` names \`${name}\`, which it does not have.`,
          );
        }
        return [name, fieldFilter(table, name, schema).optional()];
      }),
    ),
  );
  return base.extend({ OR: z.array(base).max(20).optional(), NOT: base.optional() });
}

const FRAMEWORK_SCHEMAS: Record<string, z.ZodType> = {
  createdAt: z.date(),
  updatedAt: z.date(),
  createdBy: z.string().nullable(),
};

function fieldFilter(table: string, name: string, schema: z.ZodType): z.ZodType {
  const { core, nullable } = unwrap(schema);
  const element = elementOf(core);
  if (element !== undefined) {
    const many = z.array(element).max(1000).optional();
    return z.strictObject({ has: element.optional(), hasAny: many, hasAll: many });
  }
  if (storageOf(core) === "JSON") {
    throw new TypeError(
      `The filter of \`${table}\` cannot compare \`${name}\`: it holds an object.`,
    );
  }
  const type = typeOf(core);
  const one = type === "date" ? When : core;
  const value = nullable ? one.nullable() : one;
  const several = z.array(value).max(1000).optional();
  const compared = one.optional();
  return z.union([
    value,
    z.strictObject({
      ne: value.optional(),
      in: several,
      notIn: several,
      ...(type === "boolean" ? {} : { gt: compared, gte: compared, lt: compared, lte: compared }),
      ...(type === "string"
        ? { contains: z.string().max(200).optional(), startsWith: z.string().max(200).optional() }
        : {}),
    }),
  ]);
}
