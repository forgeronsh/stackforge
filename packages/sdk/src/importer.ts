import type { z } from "zod";

import type { Context } from "./context.ts";
import type { OperationDefinition } from "./operations.ts";
import { exportOperation, type ExportCall, type ExportAnswer } from "./runtime/exporter.ts";
import { importOperation, type ImportAnswer, type ImportCall } from "./runtime/importer.ts";
import type { ExporterOptions, ImportedRow, ImporterOptions } from "./transfers.ts";

/*
 * Files in and out of a table. Each declaration is one action, which a page or an agent calls
 * (`do: "upload"`, then `"read"`, `"start"`, `"status"`), and the long work behind it. Every row
 * goes through the code of the app, so through its rules. Both need `jobs.background` in app.ts.
 */

export type ImporterDefinition = OperationDefinition<typeof ImportCall, typeof ImportAnswer>;

/**
 * Rows from an Excel (.xlsx), CSV or JSON file, 100,000 and 100 MB at most (20 MB for Excel), in
 * `imports/`:
 * `importer({ name, description, access, into: "companies", row, match: ["domain"] },
 *   (row, { companies }, { existing }) => existing ? companies.patch(existing.id, row) : ...)`.
 * What throws refuses the row alone, and the others go on; the refused ones come back in a file,
 * with the reason. The code may run again for a row whose writes were not saved.
 */
export function importer<R extends z.ZodObject, const T extends string>(
  options: ImporterOptions<R, T>,
  run: (row: z.output<R>, ctx: Context, info: ImportedRow<T>) => Promise<unknown> | unknown,
): ImporterDefinition {
  return importOperation(options as never, run as never);
}

export type ExporterDefinition = OperationDefinition<typeof ExportCall, typeof ExportAnswer>;

/**
 * The rows of a table as an Excel, CSV or JSON Lines file, in `exports/`, with an address that expires.
 * The custom fields of the table come after the columns. Each export is in the audit log.
 */
export function exporter<const T extends string>(options: ExporterOptions<T>): ExporterDefinition {
  return exportOperation(options);
}
