/* What `readSheet()` gives and `writeSheet()` takes (sheet.ts). */

/** What a cell holds; for a formula, its last result. A date is in UTC. */
export type SheetCell = string | number | boolean | Date | null;

export interface SheetRow {
  /** The number Excel shows beside the row. */
  line: number;
  cells: SheetCell[];
}

export interface SheetColumn {
  title: string;
  /** In characters; without it, that of the title. */
  width?: number;
  /** As Excel writes it: `"0.00%"`, `"#,##0.00 €"`, `"dd/mm/yyyy"`. */
  format?: string;
}

export interface Sheet {
  /** The name on its tab, cut at 31 characters. */
  name: string;
  columns: readonly (string | SheetColumn)[];
  /**
   * Its cells in the order of `columns`. A text stays a text, even `=1+1`: a formula is
   * `{ formula: "SUM(B2:B9)" }`. A text of more than 32,767 characters is cut, as Excel wants it.
   */
  rows: Iterable<readonly unknown[]> | AsyncIterable<readonly unknown[]>;
}
