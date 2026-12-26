import { z } from "zod";

import type { Context } from "../context.ts";
import { StackforgeError } from "../errors.ts";
import type { ExporterOptions } from "../transfers.ts";
import { action, type OperationDefinition } from "../operations.ts";
import { workflow, type WorkflowDefinition } from "../workflow.ts";
import { toJson } from "./codec.ts";
import { csvLine } from "./csv.ts";
import { insideOf } from "./inside.ts";
import { SHEET_TYPE, storedCell, sheetFile } from "./xlsx-write.ts";
import {
  addTransfer,
  clean,
  cleanLater,
  findTransfer,
  keepTransfer,
  lastTransfers,
  linkTo,
  newTransferId,
  stateNow,
  textStream,
  withWork,
  workName,
  type Transfer,
} from "./transfer.ts";

export const ExportCall = z.object({
  do: z
    .enum(["start", "status", "cancel", "list"])
    .describe('"start" gives an `id`; "status" then gives the address of the file.'),
  id: z.string().optional(),
  format: z.enum(["csv", "jsonl", "xlsx"]).default("csv").describe('"xlsx" is for Excel.'),
  delimiter: z
    .enum([",", ";", "\t"])
    .default(",")
    .describe('For "csv": Excel in French opens ";".'),
  where: z.record(z.string(), z.json()).optional().describe("A filter on the fields it allows."),
});

const Export = z.object({
  id: z.string(),
  state: z.enum(["running", "done", "failed", "cancelled"]),
  by: z.string().nullable(),
  at: z.string(),
  rows: z.int(),
  /** Where to download the file, for an hour. */
  url: z.string().optional(),
  error: z.string().optional(),
});
export const ExportAnswer = Export.partial().extend({ exports: z.array(Export).optional() });

interface Data {
  format: "csv" | "jsonl" | "xlsx";
  delimiter: string;
  where?: Record<string, unknown>;
  rows: number;
}
const PAGE = 500;
const TYPES = { csv: "text/csv", jsonl: "application/x-ndjson", xlsx: SHEET_TYPE };

export function exportOperation(
  options: ExporterOptions,
): OperationDefinition<typeof ExportCall, typeof ExportAnswer> {
  const { name, description, access, from, filter = [], columns } = options;
  const fileOf = (id: string, { format }: Data) => `exports/${id}/file.${format}`;
  const paths = Object.entries(columns).map(([title, path]) => ({ title, path: path.split(".") }));
  const related = [...new Set(paths.filter((p) => p.path.length > 1).map((p) => p.path[0]!))];

  /** The titles, then the rows page by page. */
  async function* grid(ctx: Context, data: Data): AsyncGenerator<unknown[][]> {
    const { tables, writes } = insideOf(ctx);
    const table = ctx[from];
    const customs: { id: string; label: string }[] =
      tables.get(from)?.customFields === true ? await table.fields.list() : [];
    const titles = [...paths.map((p) => p.title), ...customs.map((f) => f.label)];
    yield [titles];
    let after: string | null = null;
    do {
      const page: { rows: Record<string, any>[]; next: string | null } = await table.page({
        ...(data.where === undefined ? {} : { where: data.where }),
        ...(related.length === 0
          ? {}
          : { with: Object.fromEntries(related.map((r) => [r, true])) }),
        limit: PAGE,
        after,
      });
      // The file is what the table was, page after page: a write meanwhile is no conflict.
      writes.forgetReads();
      data.rows += page.rows.length;
      if (page.rows.length > 0)
        yield page.rows.map((row) => [
          ...paths.map(({ path }) => path.reduce<any>((value, key) => value?.[key], row)),
          ...customs.map((f) => row["custom"][f.id]),
        ]);
      after = page.next;
    } while (after !== null);
  }

  async function fileFrom(ctx: Context, data: Data): Promise<ReadableStream<Uint8Array>> {
    const pages = grid(ctx, data);
    const [titles] = (await pages.next()).value as [string[]];
    if (data.format === "xlsx") {
      const rows = (async function* () {
        for await (const page of pages) for (const row of page) yield row.map(storedCell);
      })();
      return sheetFile([{ name: from, columns: titles, rows }]);
    }
    const line = (cells: unknown[]) =>
      data.format === "csv"
        ? csvLine(cells, data.delimiter)
        : `${JSON.stringify(Object.fromEntries(titles.map((t, i) => [t, toJson(cells[i]) ?? null])))}\n`;
    return textStream(
      (async function* () {
        // The mark that tells Excel that this is UTF-8.
        if (data.format === "csv") yield `\ufeff${line(titles)}`;
        for await (const page of pages) yield page.map(line).join("");
      })(),
    );
  }

  const work: WorkflowDefinition = workflow(
    {
      name: workName(name),
      description,
      input: z.object({ id: z.string(), do: z.enum(["export", "clean"]) }),
    },
    async ({ id, do: what }, { step }) => {
      if (what === "clean") {
        await step.run("clean", (ctx) => clean(ctx, "exports", id));
        return;
      }
      await step.run("write", async (ctx) => {
        const { data } = await findTransfer<Data>(ctx, name, id);
        data.rows = 0;
        const body = await fileFrom(ctx, data);
        await ctx.files.put(fileOf(id, data), body, { contentType: TYPES[data.format] });
        keepTransfer(ctx, id, data, "done");
        ctx.audit.record(name, { id, rows: data.rows, where: data.where ?? null });
      });
    },
  ) as WorkflowDefinition;

  const shown = async (ctx: Context, one: Transfer<Data>, link = false) => {
    const run = one.state === "running" ? await ctx.workflows.get(work, { key: one.id }) : null;
    const now = stateNow(one.state, run);
    return {
      id: one.id,
      ...(now as { state: "running" }),
      by: one.by,
      at: one.at,
      rows: one.data.rows,
      ...(link && now.state === "done"
        ? {
            url: await linkTo(
              ctx,
              fileOf(one.id, one.data),
              `${workName(name)}-${one.at.slice(0, 10)}.${one.data.format}`,
            ),
          }
        : {}),
    };
  };

  const operation = action(
    { name, description, access, input: ExportCall, output: ExportAnswer },
    async (input, ctx) => {
      if (input.do === "list") {
        const all = await lastTransfers<Data>(ctx, name);
        return { exports: await Promise.all(all.map((one) => shown(ctx, one))) };
      }
      if (input.do === "status") return shown(ctx, await findTransfer(ctx, name, input.id), true);
      if (input.do === "cancel") {
        const one = await findTransfer<Data>(ctx, name, input.id);
        if (await ctx.workflows.cancel(work, { key: one.id })) {
          one.state = "cancelled";
          keepTransfer(ctx, one.id, one.data, one.state);
        }
        return shown(ctx, one);
      }
      const { where, format, delimiter } = input;
      const unknown = Object.keys(where ?? {}).filter((field) => !filter.includes(field));
      if (unknown.length > 0)
        throw new StackforgeError(
          "INVALID_INPUT",
          `\`${name}\` cannot filter on \`${unknown.join("`, `")}\`${filter.length === 0 ? "" : `: it can on \`${filter.join("`, `")}\``}.`,
        );
      // A filter that says nothing valid is refused now, not by the work.
      if (where !== undefined) await ctx[from].count(where);
      const id = newTransferId("exp");
      const data: Data = {
        format,
        delimiter,
        ...(where === undefined ? {} : { where }),
        rows: 0,
      };
      addTransfer(ctx, name, id, "running", data);
      await ctx.workflows.start(work, { id, do: "export" }, { key: id });
      await cleanLater(ctx, work, id);
      return { id, state: "running" as const, rows: 0 };
    },
  );
  return withWork(operation, work);
}
