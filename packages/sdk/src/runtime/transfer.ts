import type { Context, RunState } from "../context.ts";
import { DEFINITION, brand, type Branded } from "../definition.ts";
import { StackforgeError, isStackforgeError } from "../errors.ts";
import type { WorkflowDefinition } from "../workflow.ts";
import { WriteConflict, select } from "./database.ts";
import { insideOf } from "./inside.ts";

/*
 * What imports and exports share: a row of `_sf_transfer`, a table the host makes in every
 * database, says how far each one is. It is saved with the rows it counts, so work that stops
 * goes on from the last ones saved. Everything goes away, files included, after 30 days.
 */

const KEPT_MS = 30 * 86_400_000;
/** How long the address of a file works. */
const LINK_SECONDS = 3600;

export interface Transfer<Data> {
  id: string;
  by: string | null;
  at: string;
  state: string;
  data: Data;
}

/** `companies.import` works as the workflow `companies-import`. */
export function workName(name: string): string {
  if (!/^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$/.test(name) || name.length > 40)
    throw new TypeError(
      `An importer or an exporter is named \`module.verb\`, in lowercase and dashes, 40 characters at most: not \`${name}\`.`,
    );
  return name.replace(".", "-");
}

export const newTransferId = (kind: "imp" | "exp"): string =>
  `${kind}_${crypto.randomUUID().replaceAll("-", "")}`;

/** Text as it is made, for `files.put`. */
export function textStream(parts: AsyncIterator<string>): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    async pull(controller) {
      const { done, value } = await parts.next();
      if (done) controller.close();
      else controller.enqueue(encoder.encode(value));
    },
  });
}

export function addTransfer(ctx: Context, name: string, id: string, state: string, data: object) {
  insideOf(ctx).writes.add({
    sql: "INSERT INTO _sf_transfer (id, name, by, at, state, data) VALUES (?, ?, ?, ?, ?, ?)",
    params: [id, name, ctx.person.id, ctx.clock.now().toISOString(), state, JSON.stringify(data)],
  });
}

const COLUMNS = "SELECT id, by, at, state, data FROM _sf_transfer WHERE name = ?";
const transferOf = <Data>(row: Record<string, unknown>): Transfer<Data> => ({
  id: String(row["id"]),
  by: row["by"] as string | null,
  at: String(row["at"]),
  state: String(row["state"]),
  data: JSON.parse(String(row["data"])) as Data,
});

export async function findTransfer<Data>(
  ctx: Context,
  name: string,
  id: string | undefined,
): Promise<Transfer<Data>> {
  if (id === undefined)
    throw new StackforgeError("INVALID_INPUT", "Say which one: `id`, as the first call gave it.");
  const [row] = await select(insideOf(ctx).writes, `${COLUMNS} AND id = ?`, [name, id]);
  if (row === undefined) throw new StackforgeError("NOT_FOUND", `\`${name}\` has no \`${id}\`.`);
  return transferOf(row);
}

export async function lastTransfers<Data>(ctx: Context, name: string): Promise<Transfer<Data>[]> {
  const { writes } = insideOf(ctx);
  const rows = await select(writes, `${COLUMNS} ORDER BY at DESC, id LIMIT 20`, [name]);
  return rows.map((row) => transferOf<Data>(row));
}

export function keepTransfer(ctx: Context, id: string, data: object, state?: string): void {
  const set = state === undefined ? "data = ?" : "data = ?, state = ?";
  insideOf(ctx).writes.add({
    sql: `UPDATE _sf_transfer SET ${set} WHERE id = ?`,
    params: [JSON.stringify(data), ...(state === undefined ? [] : [state]), id],
  });
}

/** The state to show, and why it failed: work that the host gave up said nothing itself. */
export function stateNow(state: string, run: RunState | null): { state: string; error?: string } {
  if (run?.state === "failed") return { state: "failed", error: run.error ?? "It failed." };
  return { state: run?.state === "cancelled" ? "cancelled" : state };
}

/** The address of a file; undefined on a host that hands out none, where the rest still shows. */
export async function linkTo(ctx: Context, key: string, filename: string) {
  try {
    return (await ctx.files.url(key, { filename, expiresSeconds: LINK_SECONDS })).url;
  } catch (error) {
    if (isStackforgeError(error) && error.code === "UNAVAILABLE") return undefined;
    throw error;
  }
}

export async function cleanLater(ctx: Context, work: WorkflowDefinition, id: string) {
  const at = new Date(ctx.clock.now().getTime() + KEPT_MS);
  await ctx.workflows.start(work, { id, do: "clean" }, { key: `${id}/clean`, at });
}

export async function clean(ctx: Context, folder: string, id: string): Promise<void> {
  for (const key of await ctx.files.list(`${folder}/${id}/`)) await ctx.files.delete(key);
  insideOf(ctx).writes.add({ sql: "DELETE FROM _sf_transfer WHERE id = ?", params: [id] });
}

/** Whether an error is about the row, and not about the moment. */
export const isRefusal = (error: unknown): boolean =>
  !(error instanceof WriteConflict) &&
  !(isStackforgeError(error) && ["UNAVAILABLE", "RATE_LIMITED"].includes(error.code));

/** An error as the person who imports reads it. */
export function reasonOf(error: unknown): string {
  const issues =
    (error as { issues?: { path?: PropertyKey[]; message: string }[] } | null)?.issues ?? [];
  const said = issues.map(({ path = [], message }) =>
    path.length === 0 ? message : `${path.map(String).join(".")}: ${message}`,
  );
  const text =
    said.length > 0 ? said.join(" ") : error instanceof Error ? error.message : String(error);
  return text.slice(0, 300);
}

/** The action, which carries the work behind it: the registry takes both. */
export function withWork<D extends Branded>(operation: D, work: WorkflowDefinition): D {
  const info = operation[DEFINITION];
  return brand(Object.freeze({ ...operation, work }), {
    ...info,
    options: { ...info.options, work: work.name },
  }) as unknown as D;
}

/** The work an action carries. */
export const workOf = (definition: Branded): WorkflowDefinition | undefined =>
  (definition as { work?: WorkflowDefinition }).work;
