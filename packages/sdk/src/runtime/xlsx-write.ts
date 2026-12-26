import { writeXlsxStreamSheets, type XlsxStreamSheet } from "hucre/xlsx";

import type { Sheet, SheetCell } from "../sheets.ts";

/*
 * Excel workbooks (.xlsx), written row by row. The library is behind these functions: no type of
 * it goes out of this file.
 */

export const SHEET_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
/** The longest text Excel takes in a cell. */
const LONGEST = 32_767;

const DAY = "yyyy-mm-dd";
const MOMENT = "yyyy-mm-dd hh:mm";
const isMidnight = (date: Date) => date.getTime() % 86_400_000 === 0;
/** Excel counts its days from 1900, and has none before. */
const hasDate = (date: Date) => date.getUTCFullYear() >= 1900 && date.getUTCFullYear() < 10_000;

const ISO = /^\d{4}-\d\d-\d\d(?:T\d\d:\d\d:\d\d(?:\.\d+)?Z)?$/;

/**
 * What a row of a table holds, for a cell: a date written as text (`2026-12-31`) becomes a date
 * that a spreadsheet sorts, and an object is its JSON, never the `{ formula }` of `writeSheet`.
 */
export function storedCell(value: unknown): unknown {
  if (typeof value === "object" && value !== null && !Array.isArray(value))
    return value instanceof Date ? value : JSON.stringify(value);
  if (typeof value !== "string" || !ISO.test(value)) return value;
  const date = new Date(value);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value.slice(0, 10))
    ? date
    : value;
}

/** A date as `storedCell` reads it back; the hour alone when the cell holds no day. */
export function undated(cell: SheetCell): string | number | boolean | null {
  if (!(cell instanceof Date)) return cell;
  if (Number.isNaN(cell.getTime())) return null;
  const text = cell.toISOString();
  if (cell.getUTCFullYear() < 1900) return text.slice(11, 19);
  return isMidnight(cell) ? text.slice(0, 10) : text;
}

function cellOf(value: unknown, format?: string) {
  const styled = (v: string | number | boolean | Date | null, numFmt = format) =>
    numFmt === undefined ? v : { value: v, style: { numFmt } };
  const text = (long: string) => (long.length > LONGEST ? `${long.slice(0, LONGEST - 1)}…` : long);
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return text(value);
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? styled(value) : String(value);
  if (typeof value === "bigint")
    // Excel keeps 15 digits of a number.
    return value < 10n ** 15n && value > -(10n ** 15n) ? styled(Number(value)) : String(value);
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    return hasDate(value)
      ? styled(value, format ?? (isMidnight(value) ? DAY : MOMENT))
      : value.toISOString();
  }
  if (Array.isArray(value) && value.every((v) => typeof v === "string"))
    return text(value.join(", "));
  if (typeof value === "object" && "formula" in value && typeof value.formula === "string") {
    const formula = value.formula.replace(/^=/, "");
    return format === undefined ? { formula } : { formula, style: { numFmt: format } };
  }
  return text(JSON.stringify(value));
}

/**
 * Excel takes 31 characters in the name of a sheet, without some of them nor a quote at its ends,
 * and each name once.
 */
function nameOf(name: string, taken: Set<string>): string {
  const clean = name.replace(/[[\]:*?/\\\p{Cc}]/gu, " ").replace(/^['\s]+/, "");
  let base = clean.slice(0, 31);
  while (/['\s]$/.test(base)) base = base.slice(0, -1);
  base ||= "Sheet";
  let one = base;
  for (let n = 2; taken.has(one.toLowerCase()); n += 1) one = `${base.slice(0, 27)} ${n}`;
  taken.add(one.toLowerCase());
  return one;
}

/** The bytes of a workbook, written as its rows come: its titles are bold and stay in sight. */
export function sheetFile(sheets: readonly Sheet[]): ReadableStream<Uint8Array> {
  if (sheets.length === 0) throw new TypeError("A workbook has one sheet at least.");
  const taken = new Set<string>();
  return writeXlsxStreamSheets(
    sheets.map((sheet): XlsxStreamSheet => {
      const columns = sheet.columns.map((c) => (typeof c === "string" ? { title: c } : c));
      async function* rows() {
        yield columns.map(({ title }) => ({
          value: title,
          style: { font: { bold: true } },
        }));
        for await (const row of sheet.rows)
          yield row.map((value, i) => cellOf(value, columns[i]?.format));
      }
      return {
        name: nameOf(sheet.name, taken),
        rows: rows(),
        columns: columns.map(({ title, width }) => ({
          width: width ?? Math.min(Math.max(title.length + 2, 12), 40),
        })),
        freezePane: { rows: 1 },
      };
    }),
  );
}
