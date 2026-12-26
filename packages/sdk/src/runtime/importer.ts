import { z } from "zod";

import type { Context, CustomValues, Files } from "../context.ts";
import { StackforgeError } from "../errors.ts";
import type { ImportedRow, ImporterOptions } from "../transfers.ts";
import { action, type OperationDefinition } from "../operations.ts";
import { workflow, type WorkflowDefinition } from "../workflow.ts";
import {
  fieldsToFill,
  formOf,
  guess,
  headerOf,
  questionsOf,
  readCell,
  rowsOf,
  type Field,
  type FileForm,
  type Reading,
} from "./cells.ts";
import { quote } from "./columns.ts";
import { csvLine } from "./csv.ts";
import { select } from "./database.ts";
import { insideOf, type Inside } from "./inside.ts";
import { MOST_SHEET, bytesOf, sheetsOf } from "./xlsx-read.ts";
import { SHEET_TYPE, sheetFile, storedCell } from "./xlsx-write.ts";
import {
  addTransfer,
  clean,
  cleanLater,
  findTransfer,
  isRefusal,
  keepTransfer,
  lastTransfers,
  linkTo,
  newTransferId,
  reasonOf,
  stateNow,
  textStream,
  withWork,
  workName,
  type Transfer,
} from "./transfer.ts";

/*
 * An import: the file is cut into pieces of 500 rows, kept as files; each piece is one step of a
 * workflow, which saves its rows by groups, with how far it is. A step that stops halfway goes on
 * after the last group saved, so no row is written twice. A group that the database refuses runs
 * again row by row, to know which one it was.
 */

const MOST_ROWS = 100_000;
const MOST_BYTES = 100 * 1024 ** 2;
const MOST_TEXT = 1_000_000;
const PIECE = 500;
const GROUP = 100;
/** Writes after which a group stops before its hundred rows: a batch takes 1,000. */
const ENOUGH = 500;
/** Groups of one step of an undo. */
const UNDO_GROUPS = 50;
/** Rows read to guess the columns and how numbers and dates are written. */
const SAMPLE = 5000;

const ReadingSchema = z.enum(["dayFirst", "monthFirst", ",", "."]);

export const ImportCall = z.object({
  do: z
    .enum(["upload", "read", "start", "status", "cancel", "undo", "list"])
    .describe(
      '"upload" gives an `id`, then: "read" the columns, "start" (with `dryRun` first), "status".',
    ),
  id: z.string().optional(),
  name: z.string().max(200).optional().describe("The name of the file, for `upload`."),
  size: z.int().positive().optional().describe("Its size in bytes, to send it from a browser."),
  text: z.string().max(MOST_TEXT).optional().describe("Or the file itself, when it is small."),
  sheet: z
    .string()
    .optional()
    .describe("For `read` and `start`: the sheet of an Excel file, the first one by default."),
  columns: z
    .record(z.string(), z.string().nullable())
    .optional()
    .describe("For `start`: the column of each field; without it, what `read` guessed."),
  formats: z
    .record(z.string(), ReadingSchema)
    .optional()
    .describe('For `start`: how a field is written, when `read` asks: "dayFirst", ","...'),
  dryRun: z.boolean().optional().describe("For `start`: checks every row and saves nothing."),
});

const Import = z.object({
  id: z.string(),
  state: z.enum([
    ...["open", "running", "tried", "done", "failed", "cancelled", "undoing", "undone"],
  ] as [string]),
  name: z.string(),
  by: z.string().nullable(),
  at: z.string(),
  dryRun: z.boolean(),
  total: z.int(),
  /** Rows done so far, of any kind. */
  done: z.int(),
  created: z.int(),
  updated: z.int(),
  unchanged: z.int(),
  refused: z.int(),
  /** The first rows refused; the file has them all. */
  reasons: z.array(z.object({ line: z.int(), reason: z.string() })),
  /** The file of the refused rows, for an hour: to correct and import again. */
  report: z.string().optional(),
  canUndo: z.boolean(),
  /** After an undo: rows put back, and those left alone because they changed since. */
  undone: z.int(),
  kept: z.int(),
  error: z.string().optional(),
});
export const ImportAnswer = Import.partial().extend({
  /** Where a page sends the file: `uploadFile(upload, file)`. */
  upload: z.any().optional(),
  /** The sheets of an Excel file, by name. */
  sheets: z.array(z.string()).optional(),
  columns: z
    .array(
      z.object({ title: z.string(), samples: z.array(z.string()), field: z.string().nullable() }),
    )
    .optional(),
  fields: z
    .array(
      z.object({ field: z.string(), label: z.string(), type: z.string(), required: z.boolean() }),
    )
    .optional(),
  /** What the file does not tell, to answer in `formats`. */
  questions: z
    .array(z.object({ field: z.string(), sample: z.string(), answers: z.array(ReadingSchema) }))
    .optional(),
  imports: z.array(Import).optional(),
});

type Count = "created" | "updated" | "unchanged" | "refused" | "undone" | "kept";
type Refused = { line: number; reason: string };

interface Data extends Record<Count, number> {
  file: string;
  name: string;
  form?: FileForm;
  header: string[];
  /** The place of each field in a row of the file. */
  columns: Record<string, number>;
  readings: Record<string, Reading>;
  dryRun: boolean;
  /** Dry runs, then the import: each one is a run of the workflow. */
  tries: number;
  total: number;
  done: number;
  /** Where the work is: the piece, the row in it, and those of this piece that were refused. */
  piece: number;
  at: number;
  refusals: Refused[];
  reasons: Refused[];
  /** The last entry of the history before the import, for an undo. */
  since: number | null;
  /** The entry of the history the undo has reached. */
  cursor: number | null;
}

type Cut = [line: number, cells: unknown[]];
type Run = (row: any, ctx: Context, info: ImportedRow) => unknown;

const invalid = (message: string) => new StackforgeError("INVALID_INPUT", message);
const pieceOf = (id: string, n: number) => `imports/${id}/rows/${n}.json`;
const refusedOf = (id: string, n: number) => `imports/${id}/refused/${n}.json`;
/** The refused rows go back in the kind of file they came in. */
const reportKind = ({ form }: Data) => (form?.kind === "sheet" ? "xlsx" : "csv");
const reportOf = (id: string, data: Data) => `imports/${id}/refused.${reportKind(data)}`;
const JSON_FILE = { contentType: "application/json" };

const jsonOf = async <T>(files: Files, key: string): Promise<T> => {
  const bytes = await files.get(key);
  if (bytes === null) throw new StackforgeError("NOT_FOUND", `The file \`${key}\` is gone.`);
  return JSON.parse(new TextDecoder().decode(bytes)) as T;
};

/**
 * Does `items` in one batch, as many as fit, and gives how many. What `one` throws takes back its
 * writes alone. When the database refuses the batch, it runs again and asks after each item.
 */
async function group<T>(
  inside: Inside,
  data: Data,
  items: readonly T[],
  one: (item: T) => Promise<Count>,
  refuse: (item: T, error: unknown) => void,
  end: (taken: number, undo: () => void) => Promise<void>,
): Promise<void> {
  const before = structuredClone(data);
  for (const careful of [false, true]) {
    const undoAll = inside.mark();
    try {
      let taken = 0;
      for (const item of items) {
        if (inside.writes.pending.length > ENOUGH) break;
        const undo = inside.mark();
        try {
          const count = await one(item);
          await inside.settle();
          if (careful) await tried(inside);
          data[count] += 1;
        } catch (error) {
          if (!isRefusal(error)) throw error;
          await inside.settle().catch(() => undefined);
          undo();
          refuse(item, error);
        }
        taken += 1;
      }
      await end(taken, undoAll);
      return;
    } catch (error) {
      if (careful || !isRefusal(error)) throw error;
      undoAll();
      Object.assign(data, before);
    }
  }
}

/** Any read makes the host apply the writes that wait, and say what is wrong with them. */
const tried = (inside: Inside) => inside.writes.read("SELECT 1", []);

export function importOperation(
  options: ImporterOptions,
  run: Run,
): OperationDefinition<typeof ImportCall, typeof ImportAnswer> {
  const { name, description, access, row: schema, match = [] } = options;
  const into = options.into as string;

  /** The fields a column can fill: those of `row`, then the custom ones of the table. */
  const fieldsOf = async (ctx: Context): Promise<Field[]> => {
    const custom = insideOf(ctx).tables.get(into)?.customFields === true;
    return fieldsToFill(schema, custom ? await ctx[into].fields.list() : []);
  };

  /** One row of the file, as the code of the app gets it. */
  const readRow = (fields: readonly Field[], cells: readonly unknown[], data: Data) => {
    const row: Record<string, unknown> = {};
    const custom: CustomValues = {};
    for (const field of fields) {
      const place = data.columns[field.name];
      const value =
        place === undefined
          ? field.empty
          : readCell(field, cells[place], data.readings[field.name] ?? null);
      if (value === undefined) continue;
      if (field.custom) custom[field.name] = value as never;
      else row[field.name] = value;
    }
    return { row: schema.parse(row) as Record<string, unknown>, custom };
  };

  /** Finds the rows already there: at once for a group, when one field tells them apart. */
  const finder = async (ctx: Context, rows: readonly Record<string, unknown>[]) => {
    const [only, ...more] = match as string[];
    const table = ctx[into];
    const seen = new Set<string>();
    const there = new Map<string, unknown[]>();
    const keyOf = (value: unknown) => JSON.stringify(value);
    const grouped = only !== undefined && more.length === 0;
    if (grouped) {
      const values = rows.map((row) => row[only]).filter((v) => v !== undefined && v !== null);
      const found: Record<string, unknown>[] =
        values.length === 0 ? [] : await table.list({ where: { [only]: { in: values } } });
      for (const row of found)
        there.set(keyOf(row[only]), [...(there.get(keyOf(row[only])) ?? []), row]);
    }
    return async (row: Record<string, unknown>) => {
      const where = Object.fromEntries((match as string[]).map((field) => [field, row[field]]));
      if (only === undefined || Object.values(where).some((v) => v === undefined || v === null))
        return null;
      const key = keyOf(row[only]);
      // A row of the same file may have made it just before.
      const fresh = !grouped || seen.has(key);
      seen.add(key);
      const found: unknown[] = fresh
        ? await table.list({ where, limit: 2 })
        : (there.get(key) ?? []);
      if (found.length > 1)
        throw new StackforgeError(
          "CONFLICT",
          `Several rows of \`${into}\` have this \`${match.join("`, `")}\`.`,
        );
      return (found[0] ?? null) as ImportedRow["existing"];
    };
  };

  /** Reads the file whole, once, and leaves its rows in pieces. */
  const cut = async (ctx: Context, id: string): Promise<number> => {
    const { data } = await findTransfer<Data>(ctx, name, id);
    let rows: Cut[] = [];
    data.total = 0;
    data.piece = 0;
    const put = async () => {
      await ctx.files.put(pieceOf(id, data.piece), JSON.stringify(rows), JSON_FILE);
      data.piece += 1;
      rows = [];
    };
    for await (const { line, cells } of rowsOf(ctx.files, data.file, data.form!, data.header)) {
      data.total += 1;
      if (data.total > MOST_ROWS)
        throw new StackforgeError(
          "TOO_LARGE",
          `An import takes ${MOST_ROWS} rows at most: cut the file.`,
        );
      rows.push([line, cells]);
      if (rows.length === PIECE) await put();
    }
    if (rows.length > 0) await put();
    const pieces = data.piece;
    data.piece = 0;
    if (!data.dryRun) {
      const [last] = await select(
        insideOf(ctx).writes,
        "SELECT coalesce(max(id), 0) AS id FROM _sf_history",
        [],
      );
      data.since = Number(last!["id"]);
      // Others write meanwhile, which changes nothing here.
      insideOf(ctx).writes.forgetReads();
    }
    keepTransfer(ctx, id, data);
    return pieces;
  };

  const piece = async (ctx: Context, id: string, n: number): Promise<void> => {
    const inside = insideOf(ctx);
    inside.actAs(`${name}/${id}`);
    const { data } = await findTransfer<Data>(ctx, name, id);
    const rows = await jsonOf<Cut[]>(ctx.files, pieceOf(id, n));
    while (data.at < rows.length) {
      const fields = await fieldsOf(ctx);
      const cuts = rows.slice(data.at, data.at + GROUP);
      const read = cuts.map(([line, cells]) => {
        try {
          return { line, ...readRow(fields, cells, data) };
        } catch (error) {
          return { line, error };
        }
      });
      const find = await finder(
        ctx,
        read.flatMap((r) => ("row" in r ? [r.row] : [])),
      );
      await group(
        inside,
        data,
        read,
        async (item) => {
          if (!("row" in item)) throw item.error;
          const { row, custom, line } = item;
          const existing = await find(row);
          const { dryRun } = data;
          const before = inside.writes.pending.length;
          const call = async () => run(row, ctx, { existing, custom, line, dryRun });
          await (dryRun ? inside.dry(call) : call());
          if (inside.writes.pending.length === before) return "unchanged";
          return existing === null ? "created" : "updated";
        },
        ({ line }, error) => {
          const refusal = { line, reason: reasonOf(error) };
          data.refused += 1;
          data.refusals.push(refusal);
          if (data.reasons.length < 20) data.reasons.push(refusal);
        },
        async (taken, undo) => {
          if (data.dryRun) {
            await tried(inside);
            undo();
            inside.writes.forgetReads();
          }
          data.at += taken;
          data.done += taken;
          keepTransfer(ctx, id, data);
          await inside.save();
        },
      );
    }
    if (data.refusals.length > 0) {
      const cells = new Map(rows);
      const refused = data.refusals.map(({ line, reason }) => [line, cells.get(line), reason]);
      await ctx.files.put(refusedOf(id, n), JSON.stringify(refused), JSON_FILE);
    }
    data.piece = n + 1;
    data.at = 0;
    data.refusals = [];
    keepTransfer(ctx, id, data);
  };

  /** The file of the refused rows, as they were and with the reason, then the end. */
  const finish = async (ctx: Context, id: string): Promise<void> => {
    const { data } = await findTransfer<Data>(ctx, name, id);
    const { files } = ctx;
    if (data.refused > 0) {
      const columns = [...data.header, "Line", "Reason"];
      const refused = async function* (): AsyncGenerator<unknown[]> {
        for (let n = 0; n < data.piece; n += 1) {
          if ((await files.head(refusedOf(id, n))) === null) continue;
          const rows = await jsonOf<[number, unknown[], string][]>(files, refusedOf(id, n));
          for (const [line, cells, reason] of rows)
            yield [...data.header.map((_, i) => cells[i] ?? null), line, reason];
        }
      };
      if (data.form?.kind === "sheet") {
        const rows = (async function* () {
          for await (const row of refused()) yield row.map(storedCell);
        })();
        const report = sheetFile([{ name: data.form.sheet ?? "Refused", columns, rows }]);
        await files.put(reportOf(id, data), report, { contentType: SHEET_TYPE });
      } else {
        const delimiter = data.form?.kind === "csv" ? data.form.delimiter : ",";
        const lines = (async function* () {
          yield `\ufeff${csvLine(columns, delimiter)}`;
          for await (const row of refused()) yield csvLine(row, delimiter);
        })();
        await files.put(reportOf(id, data), textStream(lines), { contentType: "text/csv" });
      }
    }
    const { dryRun, total, created, updated, unchanged, refused } = data;
    keepTransfer(ctx, id, data, dryRun ? "tried" : "done");
    if (!dryRun)
      ctx.audit.record(name, { id, file: data.name, total, created, updated, unchanged, refused });
  };

  /** Takes back what the import wrote, from the last write to the first; says whether some is left. */
  const undo = async (ctx: Context, id: string): Promise<boolean> => {
    const inside = insideOf(ctx);
    const mine = `${name}/${id}`;
    const back = `${name}/undo/${id}`;
    inside.actAs(back);
    const { data } = await findTransfer<Data>(ctx, name, id);
    for (let n = 0; n < UNDO_GROUPS; n += 1) {
      const entries = await select(
        inside.writes,
        `SELECT h.id, h."table", h.row, h.kind, h.changes,
          EXISTS (SELECT 1 FROM _sf_history AS o WHERE o."table" = h."table" AND o.row = h.row
            AND o.id > ? AND o.action IS NOT ? AND o.action IS NOT ?) AS moved,
          NOT EXISTS (SELECT 1 FROM _sf_history AS o WHERE o."table" = h."table" AND o.row = h.row
            AND o.id > h.id AND o.action IS ?) AS last
        FROM _sf_history AS h WHERE h.id > ? AND h.id < ? AND h.action = ?
        ORDER BY h.id DESC LIMIT ${GROUP}`,
        [data.since, mine, back, mine, data.since, data.cursor ?? Number.MAX_SAFE_INTEGER, mine],
      );
      if (entries.length === 0) {
        keepTransfer(ctx, id, data, "undone");
        ctx.audit.record(`${name}.undo`, { id, undone: data.undone, kept: data.kept });
        return false;
      }
      await group(
        inside,
        data,
        entries,
        async ({ table, row, kind, changes, moved, last }) => {
          const known = inside.tables.has(String(table));
          const fields = Object.entries(JSON.parse(String(changes)) as Record<string, [any]>);
          if (moved === 1 || !known || (kind !== "insert" && kind !== "update"))
            return last === 1 ? "kept" : "unchanged";
          if (kind === "insert") await ctx[String(table)].delete(String(row));
          else
            inside.writes.add({
              sql: `UPDATE ${quote(String(table))} SET ${fields.map(([field]) => `${quote(field)} = ?`).join(", ")} WHERE "id" = ?`,
              params: [...fields.map(([, [before]]) => before), String(row)],
            });
          return last === 1 ? "undone" : "unchanged";
        },
        () => {
          data.kept += 1;
        },
        async (taken) => {
          data.cursor = Number(entries[taken - 1]!["id"]);
          keepTransfer(ctx, id, data);
          await inside.save();
        },
      );
    }
    return true;
  };

  const work: WorkflowDefinition = workflow(
    {
      name: workName(name),
      description,
      input: z.object({ id: z.string(), do: z.enum(["import", "undo", "clean"]) }),
    },
    async ({ id, do: what }, { step }) => {
      if (what === "clean") {
        await step.run("clean", (ctx) => clean(ctx, "imports", id));
        return;
      }
      if (what === "undo") {
        while (await step.run("undo", (ctx) => undo(ctx, id)));
        return;
      }
      const pieces = await step.run("cut", (ctx) => cut(ctx, id));
      for (let n = 0; n < pieces; n += 1) await step.run("rows", (ctx) => piece(ctx, id, n));
      await step.run("finish", (ctx) => finish(ctx, id));
    },
  ) as WorkflowDefinition;

  const runKey = ({ id, state, data }: Transfer<Data>) =>
    state === "undoing" ? `${id}/undo` : `${id}/${data.tries}`;
  const WORKING = ["running", "undoing"];
  /** What it is doing, as the host says it: work given up or cancelled did not say it itself. */
  const current = async (ctx: Context, one: Transfer<Data>) =>
    stateNow(
      one.state,
      WORKING.includes(one.state) ? await ctx.workflows.get(work, { key: runKey(one) }) : null,
    );
  const undoable = (ctx: Context, state: string, { since, dryRun }: Data) =>
    since !== null &&
    !dryRun &&
    ["done", "failed", "cancelled"].includes(state) &&
    insideOf(ctx).tables.get(into)?.history !== undefined;

  const shown = async (ctx: Context, one: Transfer<Data>, link = false) => {
    const now = await current(ctx, one);
    const { data } = one;
    const { dryRun, total, done, created, updated, unchanged, refused, undone, kept } = data;
    const report = link && refused > 0 && ["tried", "done"].includes(now.state);
    return {
      ...{ id: one.id, ...now, name: data.name, by: one.by, at: one.at, reasons: data.reasons },
      ...{ dryRun, total, done, created, updated, unchanged, refused, undone, kept },
      ...(report
        ? {
            report: await linkTo(
              ctx,
              reportOf(one.id, data),
              `refused-${baseOf(data.name)}.${reportKind(data)}`,
            ),
          }
        : {}),
      canUndo: undoable(ctx, now.state, data),
    };
  };

  /** What the first rows say of the file. */
  const look = async (ctx: Context, data: Data, sheet?: string) => {
    const file = await ctx.files.head(data.file);
    if (file === null) throw invalid("The file has not arrived yet: send it first.");
    if (file.size > MOST_BYTES)
      throw new StackforgeError("TOO_LARGE", "An import takes a file of 100 MB at most.");
    const form = await formOf(ctx.files, data.file, sheet);
    const header = await headerOf(ctx.files, data.file, form);
    if (header.length === 0) throw invalid("The file is empty.");
    const sample: unknown[][] = [];
    for await (const { cells } of rowsOf(ctx.files, data.file, form, header)) {
      sample.push(cells);
      if (sample.length === SAMPLE) break;
    }
    if (sample.length === 0) throw invalid("The file has a title for its columns, and no row.");
    return { form, header, sample };
  };

  const start = async (ctx: Context, one: Transfer<Data>, input: z.output<typeof ImportCall>) => {
    const { data, id } = one;
    const { state } = await current(ctx, one);
    if (state === "running" || (data.tries > 0 && !data.dryRun))
      throw new StackforgeError("CONFLICT", "This file is already imported: upload it again.");
    const { form, header, sample } = await look(ctx, data, input.sheet);
    const fields = await fieldsOf(ctx);
    const given = input.columns ?? guess(fields, header);
    const columns: Record<string, number> = {};
    for (const [field, title] of Object.entries(given)) {
      if (title === null) continue;
      if (!fields.some((f) => f.name === field)) throw invalid(`No field is named \`${field}\`.`);
      const place = header.indexOf(title);
      if (place < 0) throw invalid(`The file has no column \`${title}\`.`);
      columns[field] = place;
    }
    const missing = fields.filter((f) => f.required && columns[f.name] === undefined);
    if (missing.length > 0)
      throw invalid(`No column for \`${missing.map((f) => f.name).join("`, `")}\`: say which.`);
    const { readings, questions } = questionsOf(fields, columns, sample);
    const answers = input.formats ?? {};
    const open = questions.filter((q) => !q.answers.includes(answers[q.field] as never));
    if (open.length > 0)
      throw invalid(
        `Say in \`formats\` how these are written: ${open.map((q) => `\`${q.field}\` ("${q.sample}"): ${q.answers.join(" or ")}`).join("; ")}.`,
      );
    Object.assign(data, fresh(data.file, data.name), {
      ...{ form, header, columns, readings: { ...readings, ...answers } },
      dryRun: input.dryRun === true,
      tries: data.tries + 1,
    } satisfies Partial<Data>);
    one.state = "running";
    keepTransfer(ctx, id, data, one.state);
    await ctx.workflows.start(work, { id, do: "import" }, { key: runKey(one) });
    return shownStarted(one);
  };
  /** Just started, with the writes of this call: the host does not know it yet. */
  const shownStarted = ({ id, state }: Transfer<Data>) => ({ id, state });

  const upload = async (ctx: Context, input: z.output<typeof ImportCall>) => {
    const { name: file = "import.csv", size, text } = input;
    if ((size === undefined) === (text === undefined))
      throw invalid("Give the `size` of the file to send, or its `text`.");
    if (size !== undefined && size > MOST_BYTES)
      throw new StackforgeError("TOO_LARGE", "An import takes a file of 100 MB at most.");
    const excel = /\.xlsx$/i.test(file);
    if (excel && size !== undefined && size > MOST_SHEET)
      throw new StackforgeError("TOO_LARGE", "An Excel file is read up to 20 MB: save it as CSV.");
    const id = newTransferId("imp");
    const key = `imports/${id}/source`;
    const contentType = /\.(jsonl|ndjson)$/i.test(file)
      ? "application/x-ndjson"
      : /\.json$/i.test(file)
        ? "application/json"
        : excel
          ? SHEET_TYPE
          : "text/csv";
    const sent =
      text === undefined ? await ctx.files.upload(key, { size: size!, contentType }) : undefined;
    if (text !== undefined) await ctx.files.put(key, text, { contentType });
    addTransfer(ctx, name, id, "open", fresh(key, file));
    await cleanLater(ctx, work, id);
    return { id, state: "open", ...(sent === undefined ? {} : { upload: sent }) };
  };

  const operation = action(
    { name, description, access, input: ImportCall, output: ImportAnswer },
    async (input, ctx) => {
      if (input.do === "upload") return upload(ctx, input);
      if (input.do === "list") {
        const all = await lastTransfers<Data>(ctx, name);
        return { imports: await Promise.all(all.map((one) => shown(ctx, one))) };
      }
      const one = await findTransfer<Data>(ctx, name, input.id);
      const { id, data } = one;
      switch (input.do) {
        case "status":
          return shown(ctx, one, true);
        case "start":
          return start(ctx, one, input);
        case "read": {
          const { form, header, sample } = await look(ctx, data, input.sheet);
          const fields = await fieldsOf(ctx);
          const found = guess(fields, header);
          const places = Object.fromEntries(
            Object.entries(found).map(([field, title]) => [field, header.indexOf(title)]),
          );
          return {
            id,
            ...(form.kind === "sheet"
              ? { sheets: await sheetsOf(await bytesOf((await ctx.files.stream(data.file))!)) }
              : {}),
            columns: header.map((title, i) => ({
              title,
              samples: samplesOf(sample, i),
              field: Object.keys(found).find((field) => found[field] === title) ?? null,
            })),
            fields: fields.map(({ name: field, label, type, required }) => ({
              ...{ field, label, type, required },
            })),
            questions: questionsOf(fields, places, sample).questions,
          };
        }
        case "cancel": {
          if (
            WORKING.includes(one.state) &&
            (await ctx.workflows.cancel(work, { key: runKey(one) }))
          ) {
            one.state = "cancelled";
            keepTransfer(ctx, id, data, one.state);
          }
          return shown(ctx, one);
        }
        case "undo": {
          const { state } = await current(ctx, one);
          if (!undoable(ctx, state, data))
            throw new StackforgeError(
              "CONFLICT",
              `This import cannot be undone: it needs to be over, and \`${into}\` to have a \`history\`.`,
            );
          one.state = "undoing";
          keepTransfer(ctx, id, data, one.state);
          await ctx.workflows.start(work, { id, do: "undo" }, { key: runKey(one) });
          return shownStarted(one);
        }
      }
    },
  );
  return withWork(operation, work);
}

const fresh = (file: string, name: string): Omit<Data, "tries"> & { tries: number } => ({
  ...{ file, name, header: [], columns: {}, readings: {}, dryRun: false, tries: 0 },
  ...{ total: 0, done: 0, created: 0, updated: 0, unchanged: 0, refused: 0, undone: 0, kept: 0 },
  ...{ piece: 0, at: 0, refusals: [], reasons: [], since: null, cursor: null },
});

const baseOf = (name: string) => name.replace(/\.[^.]*$/, "").replace(/[^\p{L}\p{N}_-]+/gu, "-");

const samplesOf = (sample: readonly unknown[][], place: number): string[] =>
  sample
    .map((cells) => cells[place])
    .filter((cell) => cell !== null && cell !== undefined && cell !== "")
    .slice(0, 3)
    .map((cell) => (typeof cell === "string" ? cell : JSON.stringify(cell)).slice(0, 100));
