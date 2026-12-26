import { StackforgeError } from "../errors.ts";
import type { SheetCell, SheetRow } from "../sheets.ts";
import { damaged, entriesOf, unpack, type Entry } from "./zip.ts";

/*
 * Excel workbooks (.xlsx), read row by row. An .xlsx is a ZIP of XML files: the sheet is read as it
 * is unpacked, and the texts of its cells, kept apart by Excel, are held as plain strings. A tree
 * of that XML would take fifteen times its size, more than the memory an app has. A small ZIP can
 * hold gigabytes, so what it says it holds is checked first, and no more than that is read.
 */

/** A workbook is unpacked in the memory of the app: far less of it than of a CSV file. */
export const MOST_SHEET = 20 * 1024 ** 2;
/** What one sheet unpacks to, read as it comes; and a file of the workbook that is held at once. */
const MOST_ROWS_BYTES = 256 * 1024 ** 2;
const MOST_HELD = 32 * 1024 ** 2;
/** A tag or a text that goes on longer than this has no end. */
const LONGEST = 1024 ** 2;
const MOST_COLUMNS = 16_384;

const invalid = (message: string) => new StackforgeError("INVALID_INPUT", message);
const tooLarge = (message: string) => new StackforgeError("TOO_LARGE", message);

export const isZip = (bytes: Uint8Array) => bytes[0] === 0x50 && bytes[1] === 0x4b;
/** An .xls from before 2007, or an .xlsx with a password: both are in this older container. */
export const isOldOffice = (bytes: Uint8Array) =>
  bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0;

export async function bytesOf(
  file: Uint8Array | ArrayBuffer | ReadableStream<Uint8Array>,
): Promise<Uint8Array> {
  if (!(file instanceof ReadableStream)) {
    if (file.byteLength > MOST_SHEET) throw tooLarge("An Excel file is read up to 20 MB.");
    return file instanceof Uint8Array ? file : new Uint8Array(file);
  }
  const parts: Uint8Array[] = [];
  let size = 0;
  // Leaving the loop cancels what is left of the stream.
  for await (const part of file) {
    size += part.byteLength;
    if (size > MOST_SHEET) throw tooLarge("An Excel file is read up to 20 MB.");
    parts.push(part);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.byteLength;
  }
  return all;
}

interface Handler {
  open?(tag: string, attributes: string): void;
  close?(tag: string): void;
  /** What is between two tags, with its entities: see `plainText`. */
  text?(xml: string): void;
}

const TAG = /<(\/?)(?:[\w.-]+:)?([\w.-]+)((?:[^"'>]|"[^"]*"|'[^']*')*)>/y;
/** What is not a tag, and its end. */
const ASIDE = [
  ["<!--", "-->"],
  ["<?", "?>"],
  ["<!", ">"],
] as const;
const CDATA = "<![CDATA[";

/** Calls `on` for the tags of an XML file, without their prefix; yields after each part of it. */
async function* scan(parts: AsyncIterable<Uint8Array>, on: Handler): AsyncGenerator<void> {
  const decoder = new TextDecoder();
  let left = "";
  const read = (xml: string) => {
    let at = 0;
    for (;;) {
      const next = xml.indexOf("<", at);
      if (next < 0) break;
      if (xml.length - next < CDATA.length && !xml.includes(">", next)) break;
      if (xml.startsWith(CDATA, next)) {
        const end = xml.indexOf("]]>", next);
        if (end < 0) break;
        on.text?.(xml.slice(at, next));
        on.text?.(xml.slice(next + CDATA.length, end).replaceAll("&", "&amp;"));
        at = end + 3;
        continue;
      }
      const aside = ASIDE.find(([start]) => xml.startsWith(start, next));
      if (aside !== undefined) {
        const end = xml.indexOf(aside[1], next);
        if (end < 0) break;
        if (next > at) on.text?.(xml.slice(at, next));
        at = end + aside[1].length;
        continue;
      }
      TAG.lastIndex = next;
      const found = TAG.exec(xml);
      if (found === null) break;
      if (next > at) on.text?.(xml.slice(at, next));
      const [, closes, tag = "", attributes = ""] = found;
      if (closes === "/") on.close?.(tag);
      else {
        on.open?.(tag, attributes);
        if (attributes.endsWith("/")) on.close?.(tag);
      }
      at = TAG.lastIndex;
    }
    left = xml.slice(at);
    if (left.length > LONGEST) throw damaged();
  };
  for await (const part of parts) {
    read(left + decoder.decode(part, { stream: true }));
    yield;
  }
  read(left + decoder.decode());
  if (left.trim() !== "") throw damaged();
  yield;
}

const attribute = (name: string) => new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`);
const valueOf = (attributes: string, name: RegExp): string | undefined => {
  const found = name.exec(attributes);
  return found === null ? undefined : (found[1] ?? found[2]);
};
const [NAME, STATE, REL, ID, TARGET, TYPE, DATE1904, FORMAT, CODE, R, S, T] = [
  ...["name", "state", "[\\w.-]+:id", "Id", "Target", "Type", "date1904"],
  ...["numFmtId", "formatCode", "r", "s", "t"],
].map(attribute) as [
  RegExp,
  RegExp,
  RegExp,
  RegExp,
  RegExp,
  RegExp,
  RegExp,
  RegExp,
  RegExp,
  RegExp,
  RegExp,
  RegExp,
];

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const plainText = (xml: string) =>
  xml.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (all, hex, decimal, name) =>
    name !== undefined
      ? (ENTITIES[name] ?? all)
      : String.fromCodePoint(hex === undefined ? Number(decimal) : Number.parseInt(hex, 16)),
  );
/** The text of a cell: Excel writes `_x0007_` for what XML cannot hold. */
const cellText = (xml: string) =>
  plainText(xml.replace(/\r\n?/g, "\n")).replace(/_x([\da-f]{4})_/gi, (_, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16)),
  );

/** The files of a workbook, by their name. */
class Workbook {
  private readonly entries: Map<string, Entry>;

  constructor(private readonly bytes: Uint8Array) {
    this.entries = new Map(entriesOf(bytes).map((entry) => [entry.name.toLowerCase(), entry]));
  }

  find(name: RegExp): string | undefined {
    return [...this.entries.values()].find((entry) => name.test(entry.name))?.name;
  }

  scan(name: string, on: Handler, most = MOST_HELD): AsyncGenerator<void> {
    const entry = this.entries.get(name.toLowerCase());
    if (entry === undefined) throw damaged();
    if (entry.size > most)
      throw tooLarge("This Excel file holds too much to be read here: cut it, or save it as CSV.");
    return scan(unpack(this.bytes, entry), on);
  }

  async read(name: string | undefined, on: Handler): Promise<void> {
    if (name === undefined) return;
    const parts = this.scan(name, on);
    while ((await parts.next()).done !== true);
  }
}

interface Found {
  book: Workbook;
  /** The sheets in sight, and the file of each one. */
  sheets: { name: string; file: string }[];
  strings: string | undefined;
  styles: string | undefined;
  from1904: boolean;
}

async function openBook(bytes: Uint8Array): Promise<Found> {
  if (isOldOffice(bytes))
    throw invalid("This Excel file has a password or is in the old .xls format: save it as .xlsx.");
  if (!isZip(bytes)) throw invalid("This file is not an Excel workbook (.xlsx).");
  const book = new Workbook(bytes);
  const main = book.find(/^xl\/workbook\d*\.xml$/i);
  if (main === undefined)
    throw invalid("This file is not an .xlsx workbook: save it as .xlsx, or as CSV.");
  const files = new Map<string, { file: string; type: string }>();
  await book.read(main.replace(/([^/]+)$/, "_rels/$1.rels"), {
    open(tag, attributes) {
      if (tag !== "Relationship") return;
      const target = plainText(valueOf(attributes, TARGET) ?? "");
      files.set(valueOf(attributes, ID) ?? "", {
        file: target.startsWith("/") ? target.slice(1) : `xl/${target.replace(/^\.\//, "")}`,
        type: (valueOf(attributes, TYPE) ?? "").replace(/^.*\//, ""),
      });
    },
  });
  const sheets: Found["sheets"] = [];
  let from1904 = false;
  await book.read(main, {
    open(tag, attributes) {
      if (tag === "workbookPr") from1904 = /^(1|true)$/.test(valueOf(attributes, DATE1904) ?? "");
      if (tag !== "sheet" || /hidden/i.test(valueOf(attributes, STATE) ?? "")) return;
      const found = files.get(valueOf(attributes, REL) ?? "");
      // A sheet that is one chart has no rows.
      if (found?.type === "worksheet")
        sheets.push({ name: plainText(valueOf(attributes, NAME) ?? ""), file: found.file });
    },
  });
  const fileOf = (type: string) => [...files.values()].find((f) => f.type === type)?.file;
  return { book, sheets, strings: fileOf("sharedStrings"), styles: fileOf("styles"), from1904 };
}

/** What the reader or the ZIP throws on bytes that make no sense is a damaged file. */
const readable = (error: unknown) => (error instanceof StackforgeError ? error : damaged());

/** The names of the sheets, in their order, without the hidden ones. */
export async function sheetsOf(bytes: Uint8Array): Promise<string[]> {
  try {
    return (await openBook(bytes)).sheets.map(({ name }) => name);
  } catch (error) {
    throw readable(error);
  }
}

/** The texts the cells point at, by number. What helps to pronounce them (`rPh`) is left out. */
async function stringsOf({ book, strings }: Found): Promise<string[]> {
  const all: string[] = [];
  let text = "";
  let [inText, aside] = [false, false];
  await book.read(strings, {
    open(tag) {
      if (tag === "si") text = "";
      else if (tag === "t") inText = !aside;
      else if (tag === "rPh") aside = true;
    },
    text(xml) {
      if (inText) text += xml;
    },
    close(tag) {
      if (tag === "si") all.push(cellText(text));
      else if (tag === "t") inText = false;
      else if (tag === "rPh") aside = false;
    },
  });
  return all;
}

/** The formats of Excel that are dates or hours, by their number; 46 counts hours past 24. */
const isDateId = (id: number) =>
  (id >= 14 && id <= 22) ||
  (id >= 27 && id <= 36) ||
  (id >= 50 && id <= 58) ||
  id === 45 ||
  id === 47;
const isDateCode = (code: string) =>
  !/\[[hms]+\]/i.test(code) && /[dmyhs]/i.test(code.replace(/"[^"]*"|\\.|\[[^\]]*\]|[_*]./g, ""));

/** For each style a cell can have, whether it shows a number as a date. */
async function datesOf({ book, styles }: Found): Promise<boolean[]> {
  const codes = new Map<number, string>();
  const all: boolean[] = [];
  let inCells = false;
  await book.read(styles, {
    open(tag, attributes) {
      if (tag === "cellXfs") inCells = true;
      const id = Number(valueOf(attributes, FORMAT) ?? 0);
      if (tag === "numFmt") codes.set(id, plainText(valueOf(attributes, CODE) ?? ""));
      if (tag !== "xf" || !inCells) return;
      const code = codes.get(id);
      all.push(code === undefined ? isDateId(id) : isDateCode(code));
    },
    close(tag) {
      if (tag === "cellXfs") inCells = false;
    },
  });
  return all;
}

/** Excel counts days from 1900, with a 29 February 1900 that never was; a Mac did from 1904. */
function dateOf(serial: number, from1904: boolean): Date {
  const days = from1904 ? serial + 1462 : serial < 60 ? serial + 1 : serial;
  return new Date(Math.round((days - 25_569) * 86_400_000));
}

/** `C12` is in the third column: 2. */
function columnOf(ref: string): number {
  let column = 0;
  for (const char of ref.toUpperCase()) {
    const letter = char.charCodeAt(0) - 64;
    if (letter < 1 || letter > 26) break;
    column = column * 26 + letter;
  }
  return column - 1;
}

/** The rows of a sheet that hold something, the first sheet by default. */
export async function* sheetRows(bytes: Uint8Array, sheet?: string): AsyncGenerator<SheetRow> {
  try {
    yield* rowsOfBook(await openBook(bytes), sheet);
  } catch (error) {
    throw readable(error);
  }
}

async function* rowsOfBook(found: Found, sheet?: string): AsyncGenerator<SheetRow> {
  const { book, sheets, from1904 } = found;
  const one = sheet === undefined ? sheets[0] : sheets.find(({ name }) => name === sheet);
  if (one === undefined)
    throw invalid(
      sheet === undefined
        ? "This Excel file shows no sheet."
        : `The file has no sheet \`${sheet}\`: it has \`${sheets.map(({ name }) => name).join("`, `")}\`.`,
    );
  const strings = await stringsOf(found);
  const dates = await datesOf(found);

  const valueOfCell = (type: string, style: number, xml: string): SheetCell => {
    switch (type) {
      case "s":
        return strings[Number(xml)] ?? null;
      case "b":
        return xml === "" ? null : /^(1|true)$/i.test(xml.trim());
      case "str":
      case "inlineStr":
      case "e":
        return cellText(xml);
    }
    if (xml.trim() === "") return null;
    if (type === "d") {
      const date = new Date(/T/.test(xml) && !/(Z|[+-]\d\d:\d\d)$/.test(xml) ? `${xml}Z` : xml);
      return Number.isNaN(date.getTime()) ? xml : date;
    }
    const number = Number(xml);
    if (Number.isNaN(number)) return cellText(xml);
    return dates[style] === true ? dateOf(number, from1904) : number;
  };

  let ready: SheetRow[] = [];
  let line = 0;
  let column = -1;
  let cells: SheetCell[] = [];
  let [type, style, value] = ["", 0, ""];
  let [inValue, aside] = [false, false];
  const parts = book.scan(
    one.file,
    {
      open(tag, attributes) {
        if (tag === "row") {
          line = Number(valueOf(attributes, R) ?? line + 1);
          column = -1;
          cells = [];
        } else if (tag === "c") {
          const ref = valueOf(attributes, R);
          column = ref === undefined ? column + 1 : columnOf(ref);
          if (column < 0 || column >= MOST_COLUMNS) throw damaged();
          type = valueOf(attributes, T) ?? "";
          style = Number(valueOf(attributes, S) ?? 0);
          value = "";
        } else if (tag === "v" || tag === "t") inValue = !aside;
        else if (tag === "rPh") aside = true;
      },
      text(xml) {
        if (inValue) value += xml;
      },
      close(tag) {
        if (tag === "v" || tag === "t") inValue = false;
        else if (tag === "rPh") aside = false;
        else if (tag === "c") {
          const cell = valueOfCell(type, style, value);
          if (cell === null || cell === "") return;
          while (cells.length < column) cells.push(null);
          cells[column] = cell;
        } else if (tag === "row" && cells.length > 0) ready.push({ line, cells });
      },
    },
    MOST_ROWS_BYTES,
  );
  for await (const _ of parts) {
    const rows = ready;
    ready = [];
    yield* rows;
  }
}
