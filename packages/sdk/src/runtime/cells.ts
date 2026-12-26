import type { z } from "zod";

import type { CustomField, Files } from "../context.ts";
import { StackforgeError } from "../errors.ts";
import { decode, elementOf, typeOf, unwrap } from "./codec.ts";
import {
  csvFormat,
  csvRows,
  dayFirst,
  decimalMark,
  readDate,
  readNumber,
  type CsvFormat,
} from "./csv.ts";
import { bytesOf, isOldOffice, isZip, sheetRows } from "./xlsx-read.ts";
import { undated } from "./xlsx-write.ts";

/*
 * From the cells of a file to the fields of a row: which column goes where, how numbers and dates
 * are written, and the value of each cell as the schema of its field wants it.
 */

/** How the cells of a column are written; null when nothing tells. */
export type Reading = "dayFirst" | "monthFirst" | "," | "." | null;

export type FileForm =
  | ({ kind: "csv" } & CsvFormat)
  | { kind: "lines" }
  | { kind: "array" }
  | { kind: "sheet"; sheet?: string };

type Kind = "text" | "number" | "boolean" | "date" | "day" | "choice" | "list" | "other";

export interface Field {
  name: string;
  label: string;
  type: Kind;
  required: boolean;
  custom: boolean;
  /** What a row has without this column, or with an empty cell. */
  empty: null | undefined;
  options: readonly string[];
  schema?: z.ZodType;
}

const invalid = (message: string) => new StackforgeError("INVALID_INPUT", message);

const CUSTOM: Record<CustomField["type"], Kind> = {
  ...{ text: "text", number: "number", boolean: "boolean", date: "day", choice: "choice" },
  ...{ choices: "list", person: "text", link: "text", url: "text" },
};

export function fieldsToFill(row: z.ZodObject, customs: readonly CustomField[]): Field[] {
  const own = Object.entries(row.shape as Record<string, z.ZodType>).map(
    ([name, schema]): Field => {
      const accepts = (value: unknown) => schema.safeParse(value).success;
      const optional = accepts(undefined);
      const nullable = accepts(null);
      const core = unwrap(schema).core;
      const element = elementOf(schema);
      return {
        name,
        label: schema.description ?? name,
        type: kindOf(core),
        required: !optional && !nullable,
        custom: false,
        empty: nullable ? null : undefined,
        options: optionsOf(element === undefined ? core : unwrap(element).core),
        schema,
      };
    },
  );
  return [
    ...own,
    ...customs.map(({ id, label, type, options = [] }): Field => ({
      ...{ name: id, label, type: CUSTOM[type], options },
      ...{ required: false, custom: true, empty: undefined },
    })),
  ];
}

function kindOf(core: z.ZodType): Kind {
  switch (typeOf(core)) {
    case "string":
      return (core as { format?: string | null }).format === "date" ? "day" : "text";
    case "number":
    case "int":
      return "number";
    case "boolean":
      return "boolean";
    case "date":
      return "date";
    case "enum":
      return "choice";
    case "array":
      return typeOf(elementOf(core)!) === "string" || typeOf(elementOf(core)!) === "enum"
        ? "list"
        : "other";
    default:
      return "other";
  }
}

const optionsOf = (core: z.ZodType): string[] =>
  typeOf(core) === "enum" ? (core as unknown as { options: string[] }).options.map(String) : [];

/** Letters and digits alone, without accents: "E-mail " and "email" are the same title. */
const plain = (text: string) =>
  text
    .normalize("NFD")
    .replace(/[^\p{L}\p{N}]/gu, "")
    .toLowerCase();

/** The column that has the name or the label of each field. */
export function guess(fields: readonly Field[], header: readonly string[]): Record<string, string> {
  const left = [...header];
  const found: Record<string, string> = {};
  for (const by of ["name", "label"] as const) {
    for (const field of fields) {
      if (found[field.name] !== undefined) continue;
      const at = left.findIndex((title) => plain(title) === plain(field[by]) && title !== "");
      if (at >= 0) found[field.name] = left.splice(at, 1)[0]!;
    }
  }
  return found;
}

/** How the numbers and the dates of each column are written, and what the person has to say. */
export function questionsOf(
  fields: readonly Field[],
  columns: Record<string, number>,
  sample: readonly unknown[][],
) {
  const readings: Record<string, Reading> = {};
  const questions: { field: string; sample: string; answers: NonNullable<Reading>[] }[] = [];
  for (const { name, type } of fields) {
    const place = columns[name];
    if (place === undefined || !["number", "date", "day"].includes(type)) continue;
    const cells = sample.map((row) => row[place]).filter((c) => typeof c === "string");
    if (type === "number") {
      readings[name] = decimalMark(cells) ?? null;
      const unclear = cells.find((c) => /[.,]/.test(c));
      if (readings[name] === null && unclear !== undefined)
        questions.push({ field: name, sample: unclear, answers: [",", "."] });
      continue;
    }
    const first = dayFirst(cells);
    readings[name] = first === undefined ? null : first ? "dayFirst" : "monthFirst";
    const unclear = cells.find(isUnclear);
    if (first === undefined && unclear !== undefined)
      questions.push({ field: name, sample: unclear, answers: ["dayFirst", "monthFirst"] });
  }
  return { readings, questions };
}

/** A date that says something else when the month comes first. */
const isUnclear = (text: string) => {
  const [day, month] = [readDate(text, true), readDate(text, false)];
  return day !== undefined && month !== undefined && day.getTime() !== month.getTime();
};

const YES = new Set(["true", "yes", "y", "1", "x", "oui", "o", "vrai"]);
const NO = new Set(["false", "no", "n", "0", "non", "faux"]);

/** The value of a cell for its field; throws what the person who imports has to correct. */
export function readCell(field: Field, given: unknown, reading: Reading): unknown {
  // A spreadsheet makes a number of a phone or a postal code.
  const words = field.type === "text" || field.type === "choice" || field.type === "list";
  const cell =
    words && (typeof given === "number" || typeof given === "boolean") ? String(given) : given;
  if (cell === null || cell === undefined || (typeof cell === "string" && cell.trim() === ""))
    return field.empty;
  // JSON has its own numbers, lists and booleans.
  if (typeof cell !== "string")
    return field.schema === undefined ? cell : decode(cell, field.schema, true);
  const text = cell.trim();
  const wrong = (what: string) => invalid(`${field.label}: "${text.slice(0, 80)}" ${what}.`);
  switch (field.type) {
    case "text":
      return text;
    case "number": {
      if (reading === null && /[.,]/.test(text) && decimalMark([text]) === undefined)
        throw wrong("can be read in two ways: say how numbers are written");
      const mark = reading === "," || reading === "." ? reading : (decimalMark([text]) ?? ".");
      const number = readNumber(text, mark);
      if (number === undefined) throw wrong("is not a number");
      return number;
    }
    case "boolean": {
      const word = plain(text);
      if (!YES.has(word) && !NO.has(word)) throw wrong('is neither "yes" nor "no"');
      return YES.has(word);
    }
    case "date":
    case "day": {
      const iso = field.type === "date" && /^\d{4}-\d\d-\d\dT/.test(text) ? new Date(text) : null;
      if (iso !== null && !Number.isNaN(iso.getTime())) return iso;
      if (reading === null && isUnclear(text))
        throw wrong("can be read in two ways: say which comes first, the day or the month");
      const date =
        readDate(text, reading !== "monthFirst") ??
        (reading === null ? readDate(text, false) : undefined);
      if (date === undefined) throw wrong("is not a date");
      return field.type === "date" ? date : date.toISOString().slice(0, 10);
    }
    case "choice":
      return choiceOf(field, text, wrong);
    case "list": {
      const items = text
        .split(/[,;\n]/)
        .map((item) => item.trim())
        .filter((item) => item !== "");
      return field.options.length === 0 ? items : items.map((item) => choiceOf(field, item, wrong));
    }
    case "other":
      try {
        return decode(JSON.parse(text), field.schema!, true);
      } catch {
        throw wrong("is not readable");
      }
  }
}

function choiceOf({ options }: Field, text: string, wrong: (what: string) => Error): string {
  const found = options.find((o) => o === text) ?? options.find((o) => plain(o) === plain(text));
  if (found === undefined) throw wrong(`is not one of ${options.slice(0, 20).join(", ")}`);
  return found;
}

/** A JSON file that is one array is read whole. */
const MOST_ARRAY = 10 * 1024 ** 2;

const opened = async (files: Files, key: string) => {
  const stream = await files.stream(key);
  if (stream === null) throw new StackforgeError("NOT_FOUND", `The file \`${key}\` is gone.`);
  return stream;
};

/** What the file is, from what it holds and not from its name. */
export async function formOf(files: Files, key: string, sheet?: string): Promise<FileForm> {
  const start = (await files.get(key, { range: { length: 1024 } })) ?? new Uint8Array();
  if (isZip(start) || isOldOffice(start))
    return { kind: "sheet", ...(sheet === undefined ? {} : { sheet }) };
  if (sheet !== undefined) throw invalid("Only an Excel file has a `sheet`.");
  const head = new TextDecoder().decode(start);
  const [first] = head.replace(/^\ufeff/, "").trimStart();
  if (first === "{") return { kind: "lines" };
  if (first === "[") return { kind: "array" };
  return { kind: "csv", ...(await csvFormat(() => opened(files, key))) };
}

/** The rows of a CSV file or of a sheet, titles included. */
async function* gridOf(
  files: Files,
  key: string,
  form: FileForm & { kind: "csv" | "sheet" },
): AsyncGenerator<{ line: number; cells: unknown[] }> {
  const stream = await opened(files, key);
  if (form.kind === "csv") yield* csvRows(stream, form);
  else
    for await (const { line, cells } of sheetRows(await bytesOf(stream), form.sheet))
      yield { line, cells: cells.map(undated) };
}

async function* objectsOf(
  files: Files,
  key: string,
  kind: "lines" | "array",
): AsyncGenerator<{ line: number; value: Record<string, unknown> }> {
  const read = (text: string, line: number) => {
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      throw invalid(`Line ${line} of the file is not JSON.`);
    }
    return value;
  };
  const object = (value: unknown, line: number) => {
    if (typeof value !== "object" || value === null || Array.isArray(value))
      throw invalid(`Row ${line} of the file is not an object.`);
    return { line, value: value as Record<string, unknown> };
  };
  if (kind === "array") {
    if (((await files.head(key))?.size ?? 0) > MOST_ARRAY)
      throw new StackforgeError(
        "TOO_LARGE",
        "A JSON array is read up to 10 MB: write one object per line (JSON Lines).",
      );
    const all = read(new TextDecoder().decode((await files.get(key)) ?? undefined), 1);
    for (const [i, value] of (all as unknown[]).entries()) yield object(value, i + 1);
    return;
  }
  const reader = (await opened(files, key)).getReader();
  const decoder = new TextDecoder();
  try {
    let left = "";
    let line = 1;
    for (;;) {
      const { done, value } = await reader.read();
      const lines = (left + decoder.decode(value, { stream: !done })).split("\n");
      left = done ? "" : lines.pop()!;
      for (const text of lines) {
        if (text.trim() !== "") yield object(read(text, line), line);
        line += 1;
      }
      if (done) return;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

/** Rows whose keys make the columns of a JSON file. */
const KEYED = 1000;

/** The titles of the columns, each one once. */
export async function headerOf(files: Files, key: string, form: FileForm): Promise<string[]> {
  if (form.kind === "lines" || form.kind === "array") {
    const keys = new Set<string>();
    let rows = 0;
    for await (const { value } of objectsOf(files, key, form.kind)) {
      for (const name of Object.keys(value)) keys.add(name);
      rows += 1;
      if (rows === KEYED) break;
    }
    return [...keys];
  }
  for await (const { cells } of gridOf(files, key, form)) {
    const seen = new Map<string, number>();
    return cells.map((cell, i) => {
      const title = String(cell ?? "").trim() || `Column ${i + 1}`;
      const count = (seen.get(title) ?? 0) + 1;
      seen.set(title, count);
      return count === 1 ? title : `${title} (${count})`;
    });
  }
  return [];
}

/** The rows under the titles, their cells in the order of `header`. */
export async function* rowsOf(
  files: Files,
  key: string,
  form: FileForm,
  header: readonly string[],
): AsyncGenerator<{ line: number; cells: unknown[] }> {
  if (form.kind === "lines" || form.kind === "array") {
    for await (const { line, value } of objectsOf(files, key, form.kind))
      yield { line, cells: header.map((title) => value[title] ?? null) };
    return;
  }
  let first = true;
  for await (const row of gridOf(files, key, form)) {
    if (!first) yield row;
    first = false;
  }
}
