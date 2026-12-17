import type { z } from "zod";

import { brand, type Branded } from "./definition.ts";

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
}

export type TableDefinition<S extends RowSchema = RowSchema> = Branded & {
  readonly name: string;
  readonly row: S;
  readonly indexes: readonly (readonly string[])[];
  /** Type only: the row this table holds. */
  readonly __row?: z.output<S>;
};

/** `export const deals = table("deals", { description, row: Deal, indexes: [["stage"]] })` */
export function table<S extends RowSchema>(
  name: string,
  options: TableOptions<S>,
): TableDefinition<S> {
  const { row, ...literal } = options;
  return brand(Object.freeze({ name, row, indexes: options.indexes ?? [] }), {
    kind: "table",
    name,
    options: { name, ...literal },
    schemas: { row },
  });
}
