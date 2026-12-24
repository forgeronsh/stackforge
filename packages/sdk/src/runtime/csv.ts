/*
 * CSV as people really have it: Excel in French writes semicolons, Windows-1252, "1 234,56" and
 * "31/12/2026". A file is read twice as a stream: once to know what it is, once for its rows.
 */

export interface CsvFormat {
  encoding: "utf-8" | "utf-16le" | "utf-16be" | "windows-1252";
  delimiter: string;
}

export interface CsvRow {
  /** The line of the file where the row starts, from 1. */
  line: number;
  cells: string[];
}

const DELIMITERS = [";", ",", "\t", "|"];
/** Characters of one row: beyond, a quote was never closed. */
const LONGEST = 1_000_000;

/** A text that a spreadsheet would run as a formula, and the same with its apostrophe. */
const FORMULA = /^\s*[=+\-@\t\r]/;
const GUARDED = /^'\s*[=+\-@\t\r]/;

type Bytes = ReadableStream<Uint8Array>;

async function* texts(
  bytes: Bytes,
  decoder: InstanceType<typeof TextDecoder>,
): AsyncIterable<string> {
  const reader = bytes.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      yield decoder.decode(value, { stream: true });
    }
    yield decoder.decode();
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

/** What a file is: its encoding, from all of it, and what separates its cells, from its first row. */
export async function csvFormat(open: () => Promise<Bytes>): Promise<CsvFormat> {
  const encoding = await encodingOf(await open());
  let head = "";
  for await (const text of texts(await open(), new TextDecoder(encoding))) {
    head += text;
    if (head.length > 65_536) break;
  }
  // The header alone: in the rows, a comma is as often in a text or a number as between two.
  const seen = new Map(DELIMITERS.map((d) => [d, 0]));
  let quoted = false;
  for (const char of head.replace(/^[\r\n]+/, "")) {
    if (char === '"') quoted = !quoted;
    else if (!quoted && (char === "\n" || char === "\r")) break;
    else if (!quoted && seen.has(char)) seen.set(char, seen.get(char)! + 1);
  }
  const [delimiter] = [...seen].reduce((best, one) => (one[1] > best[1] ? one : best));
  return { encoding, delimiter };
}

async function encodingOf(bytes: Bytes): Promise<CsvFormat["encoding"]> {
  const strict = new TextDecoder("utf-8", { fatal: true });
  const reader = bytes.getReader();
  let mark: number[] = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (mark.length < 2) {
        mark = [...mark, ...value.subarray(0, 2)].slice(0, 2);
        if (mark[0] === 0xff && mark[1] === 0xfe) return "utf-16le";
        if (mark[0] === 0xfe && mark[1] === 0xff) return "utf-16be";
      }
      strict.decode(value, { stream: true });
    }
    strict.decode();
    return "utf-8";
  } catch (error) {
    // Text that is not UTF-8 is what Excel saves as "CSV" on Windows.
    if (error instanceof TypeError) return "windows-1252";
    throw error;
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

/** The rows of a file, but for its empty lines. A quoted cell may hold line breaks. */
export async function* csvRows(bytes: Bytes, format: CsvFormat): AsyncIterable<CsvRow> {
  const { delimiter } = format;
  let cells: string[] = [];
  let cell = "";
  let state: "start" | "plain" | "quoted" | "closed" = "start";
  let line = 1;
  let started = 1;
  let length = 0;
  let afterReturn = false;
  const end = (): CsvRow | undefined => {
    // The apostrophe that `csvLine` puts before "+33..." is not part of the text.
    const read = [...cells, cell].map((text) => (GUARDED.test(text) ? text.slice(1) : text));
    const row = { line: started, cells: read };
    cells = [];
    cell = "";
    state = "start";
    length = 0;
    return row.cells.some((c) => c !== "") ? row : undefined;
  };
  for await (const text of texts(bytes, new TextDecoder(format.encoding))) {
    for (const char of text) {
      // "\r\n" is one line break, even cut between two parts of the file.
      const second = char === "\n" && afterReturn;
      afterReturn = char === "\r";
      const breaks = char === "\n" || char === "\r";
      if (breaks && !second) line += 1;
      length += 1;
      if (length > LONGEST)
        throw new Error(`The row of line ${started} never ends: a quote is not closed.`);
      if (state === "quoted") {
        if (char === '"') state = "closed";
        else cell += char;
      } else if (state === "closed" && char === '"') {
        cell += '"';
        state = "quoted";
      } else if (breaks) {
        if (!second) {
          const row = end();
          if (row !== undefined) yield row;
        }
        started = line;
      } else if (char === delimiter) {
        cells.push(cell);
        cell = "";
        state = "start";
      } else if (char === '"' && state === "start") state = "quoted";
      else {
        cell += char;
        state = state === "closed" ? "closed" : "plain";
      }
    }
  }
  if (state === "quoted")
    throw new Error(`The row of line ${started} never ends: a quote is not closed.`);
  const last = end();
  if (last !== undefined) yield last;
}

/**
 * How the numbers of a column are written: `,` or `.` before the decimals. Undefined when nothing
 * tells: "1,234" alone is 1234 for some and 1.234 for others.
 */
export function decimalMark(samples: readonly string[]): "," | "." | undefined {
  for (const sample of samples) {
    const text = sample.replace(/[^\d.,]/g, "");
    const last = Math.max(text.lastIndexOf(","), text.lastIndexOf("."));
    if (last < 0) continue;
    const mark = text[last] as "," | ".";
    const other = mark === "," ? "." : ",";
    if (text.includes(other)) return mark;
    // Twice the same one, it groups the thousands.
    if (text.indexOf(mark) !== last) return other;
    if (text.length - last - 1 !== 3 || last > 3 || /^0?$/.test(text.slice(0, last))) return mark;
  }
  return undefined;
}

/** `1 234,56`, `(12.50)`, `1 234 €`, `-3`; undefined for what is not a number. */
export function readNumber(text: string, mark: "," | "."): number | undefined {
  const bare = text.replace(/[\s\u00a0\u202f'’]|€|\$|£/g, "");
  const negative = /^\(.*\)$/.test(bare);
  const digits = (negative ? bare.slice(1, -1) : bare).replace(/^\u2212/, "-");
  const group = mark === "," ? "\\." : ",";
  const shape = new RegExp(`^[+-]?(\\d+|\\d{1,3}(${group}\\d{3})+)?(\\${mark}\\d*)?$`);
  if (!/\d/.test(digits) || !shape.test(digits)) return undefined;
  const number = Number(digits.replaceAll(mark === "," ? "." : ",", "").replace(mark, "."));
  return Number.isFinite(number) ? (negative ? -number : number) : undefined;
}

const DATE =
  /^(\d{1,4})[/.-](\d{1,2})[/.-](\d{1,4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z)?)?$/;

/**
 * Which comes first in the dates of a column, the day or the month. Undefined when nothing tells
 * ("01/02/2026" alone): the person who imports says it, once.
 */
export function dayFirst(samples: readonly string[]): boolean | undefined {
  for (const sample of samples) {
    const [, first, second] = DATE.exec(sample.trim()) ?? [];
    if (first === undefined || second === undefined || first.length === 4) continue;
    if (Number(first) > 12) return true;
    if (Number(second) > 12) return false;
  }
  return undefined;
}

/** `31/12/2026`, `2026-12-31`, `31.12.2026 14:30`, in UTC; undefined for what is not a date. */
export function readDate(text: string, day: boolean): Date | undefined {
  const [, a, b, c, hour = "0", minute = "0", second = "0"] = DATE.exec(text.trim()) ?? [];
  if (a === undefined || b === undefined || c === undefined) return undefined;
  const [year, month, date] = a.length === 4 ? [a, b, c] : day ? [c, b, a] : [c, a, b];
  // Two digits say no century.
  if (year.length !== 4 || date.length > 2) return undefined;
  const parts = [year, month, date, hour, minute, second].map(Number) as number[];
  const [y, m, d, h, i, s] = parts as [number, number, number, number, number, number];
  const found = new Date(Date.UTC(y, m - 1, d, h, i, s));
  const same =
    found.getUTCFullYear() === y && found.getUTCMonth() === m - 1 && found.getUTCDate() === d;
  return same && h < 24 && i < 60 && s < 60 ? found : undefined;
}

/**
 * One row to write. A text that a spreadsheet would run as a formula gets an apostrophe before
 * it; a number stays a number, a negative one too.
 */
export function csvLine(cells: readonly unknown[], delimiter = ","): string {
  return `${cells
    .map((value) => {
      if (value === null || value === undefined) return "";
      if (typeof value === "number" || typeof value === "bigint" || typeof value === "boolean")
        return String(value);
      const text = value instanceof Date ? value.toISOString() : textOf(value);
      const safe = FORMULA.test(text) ? `'${text}` : text;
      return /["\r\n]/.test(safe) || safe.includes(delimiter) || /^\s|\s$/.test(safe)
        ? `"${safe.replaceAll('"', '""')}"`
        : safe;
    })
    .join(delimiter)}\r\n`;
}

const textOf = (value: unknown): string =>
  typeof value === "string"
    ? value
    : Array.isArray(value) && value.every((v) => typeof v === "string")
      ? value.join(", ")
      : JSON.stringify(value);
