import type { z } from "zod";

import type { AppTables, CustomValues, RowIn } from "./context.ts";

/* What `importer()` and `exporter()` are given (importer.ts). */

type Existing<T> = T extends keyof AppTables ? RowIn<T> : Record<string, any> & { id: string };

export interface ImportedRow<T extends string = string> {
  /** The row of the table that has the same `match`; null when there is none, or no `match`. */
  existing: Existing<T> | null;
  /** The custom fields the file gives, ready for `custom` of the row. */
  custom: CustomValues;
  /** The line of the file where the row starts. */
  line: number;
  /** A try: nothing is saved, and a call that would change something elsewhere is refused. */
  dryRun: boolean;
}

export interface ImporterOptions<
  R extends z.ZodObject = z.ZodObject,
  T extends string = keyof AppTables & string,
> {
  /** `module.verb`, lowercase and dashes: `companies.import`. */
  name: string;
  /** English, one sentence: what an agent reads to choose the tool. */
  description: string;
  access: string;
  /** The table the rows go in: its custom fields are offered, and its history allows an undo. */
  into: T;
  /** One row of the file. `.describe("Company name")` is another title its column may have. */
  row: R;
  /** The fields that say that a row is already in the table: `["domain"]`. */
  match?: (keyof z.output<R> & string)[];
}

export interface ExporterOptions<T extends string = string> {
  /** `module.verb`, lowercase and dashes: `deals.export`. */
  name: string;
  description: string;
  access: string;
  from: T;
  /** The fields a caller may filter on. */
  filter?: string[];
  /** Title of each column, and its field or the field of a relation: `{ Company: "company.name" }`. */
  columns: Record<string, string>;
}
