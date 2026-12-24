import { z } from "zod";

import type { SqlValue } from "@stackforge/contracts/host-api";

import type {
  CustomField,
  CustomFieldChange,
  CustomFieldInput,
  CustomFields,
  CustomValue,
} from "../context.ts";
import type { TableDefinition } from "../data.ts";
import { StackforgeError } from "../errors.ts";
import { invalid, quote, type Tables } from "./columns.ts";
import { select, type Writes } from "./database.ts";

/*
 * The fields an admin adds to a table without a developer. Their definitions are rows of
 * `_sf_field`, a table the host makes in every database; their values are one JSON column of the
 * table, `custom`, under ids that never change. They are read and written like the rows of the
 * app, so a value checked against a definition that changed meanwhile is a conflict.
 */

const TYPES = [
  ...["text", "number", "boolean", "date", "choice", "choices", "person", "link", "url"],
] as readonly CustomField["type"][];
/** Fields of one table, and those among them that have an index. */
const MOST = 100;
const FAST = 20;
/** Days a removed field can come back, with its values. */
const KEPT_DAYS = 30;

type Values = Record<string, CustomValue | null>;
interface Known extends CustomField {
  readonly table: string;
  readonly removed: boolean;
}

/** The definitions of the app's fields, as one call reads them. */
export class Customs {
  readonly #writes: Writes;
  #round = -1;
  #reading: Promise<unknown> | undefined;
  #known = new Map<string, Known>();

  constructor(writes: Writes) {
    this.#writes = writes;
  }

  /** Reads the definitions, once for the writes of a batch. */
  async load(): Promise<void> {
    if (this.#reading === undefined || this.#round !== this.#writes.round) {
      this.#round = this.#writes.round;
      this.#reading = select(
        this.#writes,
        `SELECT id, "table", label, description, type, options, "to", fast, removedAt FROM _sf_field ORDER BY "table", position, id`,
        [],
      ).then((rows) => {
        this.#known = new Map(rows.map((row) => [String(row["id"]), known(row)]));
      });
    }
    await this.#reading;
  }

  /** The definitions change: the next one who needs them reads them again. */
  changed(): void {
    this.#reading = undefined;
  }

  of(table: string, removed = false): Known[] {
    return [...this.#known.values()].filter((f) => f.table === table && f.removed === removed);
  }

  field(table: string, id: string): Known {
    const field = this.#known.get(id);
    if (field !== undefined && field.table === table && !field.removed) return field;
    const near = this.of(table)
      .map((f) => `${f.id} (${f.label})`)
      .join("`, `");
    throw invalid(
      `Table \`${table}\` has no custom field \`${id}\`${near === "" ? "" : `: it has \`${near}\``}.`,
    );
  }

  /**
   * Checks the values to write, one object per row. What the row already holds is not checked
   * again (`before`): a row read then written back stays valid when a field was removed since.
   */
  async check(table: string, rows: readonly Values[], before: Values = {}): Promise<void> {
    if (rows.every((values) => Object.keys(values).length === 0)) return;
    await this.load();
    const links = new Map<string, Set<string>>();
    for (const values of rows) {
      for (const [id, value] of Object.entries(values)) {
        if (Object.hasOwn(before, id) && JSON.stringify(before[id]) === JSON.stringify(value))
          continue;
        const field = this.field(table, id);
        if (value === null) continue;
        const parsed = schemaOf(field).safeParse(value);
        if (!parsed.success) {
          throw new StackforgeError(
            "INVALID_INPUT",
            `\`${field.label}\` of \`${table}\` is not valid.`,
            {
              issues: parsed.error.issues.map((i) => ({
                path: ["custom", id, ...(i.path as (string | number)[])],
                message: i.message,
              })),
            },
          );
        }
        if (field.to !== undefined) {
          const ids = links.get(field.to) ?? new Set();
          links.set(field.to, ids.add(value as string));
        }
      }
    }
    for (const [to, ids] of links) {
      const missing = await select(
        this.#writes,
        `SELECT value FROM json_each(?) WHERE value NOT IN (SELECT "id" FROM ${quote(to)}) LIMIT 1`,
        [JSON.stringify([...ids])],
      );
      if (missing[0] !== undefined)
        throw invalid(`No row \`${String(missing[0]["value"])}\` in \`${to}\`.`);
    }
  }
}

const all = new WeakMap<Writes, Customs>();

export function customsOf(writes: Writes): Customs {
  const there = all.get(writes);
  if (there !== undefined) return there;
  const made = new Customs(writes);
  all.set(writes, made);
  return made;
}

const Text = z.string().min(1).max(10_000);
const WebAddress = z.url({ protocol: /^https?$/ }).max(2000);

function schemaOf({ type, options }: CustomField): z.ZodType {
  switch (type) {
    case "text":
      return Text;
    case "number":
      return z.number();
    case "boolean":
      return z.boolean();
    case "date":
      return z.iso.date();
    case "choice":
      return z.enum(options ?? []);
    case "choices":
      return z.array(z.enum(options ?? [])).max(100);
    case "person":
    case "link":
      return z.string().min(1).max(200);
    case "url":
      return WebAddress;
  }
}

function known(row: Record<string, unknown>): Known {
  const { id, table, label, description, type, options, to, fast, removedAt } = row;
  return Object.freeze({
    id: String(id),
    table: String(table),
    label: String(label),
    type: type as CustomField["type"],
    ...(description === null ? {} : { description: String(description) }),
    ...(options === null ? {} : { options: JSON.parse(String(options)) as string[] }),
    ...(to === null ? {} : { to: String(to) }),
    fast: fast === 1,
    removed: removedAt !== null,
  });
}

const shown = ({ table: _table, removed: _removed, ...field }: Known): CustomField => field;

const Label = z.string().trim().min(1).max(80);
const Description = z.string().trim().max(500).nullable().optional();
const Options = z.array(z.string().trim().min(1).max(100)).min(1).max(500);
const Change = z.strictObject({
  label: Label.optional(),
  description: Description,
  options: Options.optional(),
  fast: z.boolean().optional(),
});
const Input = Change.extend({
  label: Label,
  type: z.enum(TYPES as [CustomField["type"]]),
  to: z.string().optional(),
});

function read<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  throw new StackforgeError("INVALID_INPUT", "This custom field is not valid.", {
    issues: parsed.error.issues.map((i) => ({
      path: i.path as (string | number)[],
      message: i.message,
    })),
  });
}

/** `companies.fields`: the custom fields of one table. */
export function fieldsOf(
  definition: TableDefinition,
  tables: Tables,
  writes: Writes,
  stamp: () => { now: string; by: string },
): CustomFields {
  const { name } = definition;
  const customs = customsOf(writes);
  const load = async () => {
    if (!definition.customFields)
      throw invalid(`\`fields\` on \`${name}\` needs \`customFields: true\` in its table.`);
    await customs.load();
  };
  const write = (sql: string, params: SqlValue[]) => {
    writes.add({ sql, params });
    customs.changed();
  };
  const conflict = (message: string) => new StackforgeError("CONFLICT", message);
  const freeLabel = (label: string, except?: string) => {
    const same = (other: string) => other.toLowerCase() === label.toLowerCase();
    if (customs.of(name).some((f) => f.id !== except && same(f.label)))
      throw conflict(`\`${name}\` already has a custom field \`${label}\`.`);
  };
  const roomForFast = () => {
    if (customs.of(name).filter((f) => f.fast).length >= FAST)
      throw invalid(`A table has ${FAST} custom fields with \`fast\` at most.`);
  };
  const listed = (type: string, options: readonly string[] | undefined) => {
    const choice = type === "choice" || type === "choices";
    if (choice !== (options !== undefined))
      throw invalid(`\`options\` goes with the types "choice" and "choices", which need it.`);
    if (options !== undefined && new Set(options).size !== options.length)
      throw invalid("Two `options` are the same.");
  };
  return Object.freeze({
    list: async (options: { removed?: boolean | undefined } = {}) => {
      await load();
      return customs.of(name, options.removed === true).map(shown);
    },
    define: async (input: CustomFieldInput) => {
      const { label, type, description, options, to, fast = false } = read(Input, input);
      await load();
      listed(type, options);
      if ((type === "link") !== (to !== undefined))
        throw invalid('`to` names the table that a "link" points at.');
      if (to !== undefined && !tables.has(to)) throw invalid(`No table is named \`${to}\`.`);
      if (customs.of(name).length >= MOST)
        throw invalid(`A table has ${MOST} custom fields at most.`);
      freeLabel(label);
      if (fast) roomForFast();
      const id = newId();
      const { now, by } = stamp();
      write(
        `INSERT INTO _sf_field (id, "table", label, description, type, options, "to", fast, position, createdAt, createdBy)` +
          ` SELECT ?, ?, ?, ?, ?, ?, ?, ?, coalesce(max(position), 0) + 1, ?, ? FROM _sf_field WHERE "table" = ?`,
        [
          ...[id, name, label, description || null, type],
          ...[options === undefined ? null : JSON.stringify(options), to ?? null],
          ...[fast ? 1 : 0, now, by, name],
        ],
      );
      await customs.load();
      return shown(customs.field(name, id));
    },
    update: async (id: string, input: CustomFieldChange) => {
      const { label, description, options, fast } = read(Change, input);
      await load();
      const field = customs.field(name, id);
      if (options !== undefined) listed(field.type, options);
      if (label !== undefined) freeLabel(label, id);
      if (fast === true && !field.fast) roomForFast();
      write(`UPDATE _sf_field SET label = ?, description = ?, options = ?, fast = ? WHERE id = ?`, [
        label ?? field.label,
        (description === undefined ? field.description : description) || null,
        (options ?? field.options) === undefined ? null : JSON.stringify(options ?? field.options),
        (fast ?? field.fast) ? 1 : 0,
        id,
      ]);
      await customs.load();
      return shown(customs.field(name, id));
    },
    remove: async (id: string) => {
      await load();
      customs.field(name, id);
      write("UPDATE _sf_field SET removedAt = ? WHERE id = ?", [stamp().now, id]);
    },
    restore: async (id: string) => {
      await load();
      const field = customs.of(name, true).find((f) => f.id === id);
      if (field === undefined)
        throw new StackforgeError("NOT_FOUND", `No custom field \`${id}\` was removed.`);
      if (customs.of(name).length >= MOST)
        throw invalid(`A table has ${MOST} custom fields at most.`);
      freeLabel(field.label);
      if (field.fast) roomForFast();
      write("UPDATE _sf_field SET removedAt = NULL WHERE id = ?", [id]);
      await customs.load();
      return shown(customs.field(name, id));
    },
  });
}

/** Eight letters or digits: the id goes into the SQL of a filter and of an index. */
function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return `cf_${Array.from(bytes, (b) => (b % 36).toString(36)).join("")}`;
}

/** Deletes for good the fields removed long enough ago, and the values they had. */
export async function dropFields(tables: Tables, writes: Writes, at: Date): Promise<void> {
  if (![...tables.values()].some((t) => t.customFields)) return;
  const before = new Date(at.getTime() - KEPT_DAYS * 86_400_000).toISOString();
  const gone = await select(
    writes,
    `SELECT id, "table" FROM _sf_field WHERE removedAt <= ? ORDER BY id`,
    [before],
  );
  for (const { id, table } of gone) {
    writes.forgetReads();
    if (tables.get(String(table))?.customFields === true) {
      const path = `$.${String(id)}`;
      writes.add({
        sql: `UPDATE ${quote(String(table))} SET "custom" = json_remove("custom", ?) WHERE json_type("custom", ?) IS NOT NULL`,
        params: [path, path],
      });
    }
    writes.add({ sql: "DELETE FROM _sf_field WHERE id = ?", params: [String(id)] });
    await writes.flush();
  }
}
