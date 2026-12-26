import { bytesOf, sheetRows, sheetsOf } from "./runtime/xlsx-read.ts";
import { sheetFile } from "./runtime/xlsx-write.ts";
import type { Sheet, SheetRow } from "./sheets.ts";

/*
 * Excel workbooks in the code of an app. Rows that go in or out of a table are better served by
 * `importer()` and `exporter()`, which read and write the same files.
 */

/**
 * The rows of an .xlsx file of 20 MB at most, the empty ones left out:
 * `for await (const { line, cells } of readSheet(await files.stream("prices.xlsx")))`.
 * It reads the first sheet in sight, or the one named `sheet`.
 */
export async function* readSheet(
  file: Uint8Array | ArrayBuffer | ReadableStream<Uint8Array>,
  options: { sheet?: string } = {},
): AsyncGenerator<SheetRow> {
  yield* sheetRows(await bytesOf(file), options.sheet);
}

/** The names of the sheets of an .xlsx file, the hidden ones left out. */
export async function sheetNames(
  file: Uint8Array | ArrayBuffer | ReadableStream<Uint8Array>,
): Promise<string[]> {
  return sheetsOf(await bytesOf(file));
}

/**
 * An .xlsx file, of one sheet or several, written as the rows come, whatever their number:
 * `files.put("sales.xlsx", writeSheet({ name: "Sales", columns: ["Month", "Total"], rows }))`.
 */
export function writeSheet(sheets: Sheet | readonly Sheet[]): ReadableStream<Uint8Array> {
  return sheetFile(Array.isArray(sheets) ? sheets : [sheets as Sheet]);
}
