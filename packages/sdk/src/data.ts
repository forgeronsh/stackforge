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
  return brand(Object.freeze({ name, row, indexes, unique }), {
    kind: "table",
    name,
    options: { name, ...literal },
    schemas: { row },
  });
}
