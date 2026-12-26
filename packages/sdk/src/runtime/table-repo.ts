import { limits, type SqlValue } from "@stackforge/contracts/host-api";
import type { z } from "zod";

import type {
  AggregateOptions,
  CustomValue,
  CustomValues,
  InTrash,
  ListOptions,
  RowPageOptions,
  TableRepo,
} from "../context.ts";
import { addedColumns, type TableDefinition } from "../data.ts";
import { StackforgeError } from "../errors.ts";
import { decode, decodeRow, encode } from "./codec.ts";
import { select, type Writes } from "./database.ts";
import { Columns, closed, invalid, quote, type Sql, type Tables } from "./columns.ts";
import {
  afterSql,
  condition,
  orderSql,
  readCursor,
  sortKeys,
  writeCursor,
  type SortKey,
} from "./filter.ts";
import { sqlParam } from "./host.ts";
import { customsOf, fieldsOf } from "./fields.ts";
import { entries, revert } from "./history.ts";
import { Keeper, type Hold, type Rights } from "./rights.ts";
import { eraseFamily } from "./erase.ts";
import { bury, deletion, empty, unbury } from "./trash.ts";
import { loads, type Loads } from "./load.ts";
import { excerptOf } from "./excerpt.ts";

/** Rows a `list` without a limit may give: beyond, the code must say how it reads them all. */
const LIST_CAP = 1000;
const PAGE = 50;
/** Rows of one statement of insertMany, and rows `each` reads at once. */
const CHUNK = 500;
/** Characters of one statement of insertMany: a Durable Object binds 2 MB at most. */
const CHUNK_TEXT = 500_000;

type Row = Record<string, unknown> & { id: string };

/** A table of the app, as the context gives it. */
export function tableRepo(
  definition: TableDefinition,
  tables: Tables,
  writes: Writes,
  stamp: () => { now: string; by: string },
  /** Those of the person; without, the app reads and writes everything. */
  rights?: Rights,
  /** What every read goes through, on the columns of the whole table (`outside`). */
  only?: { filter: unknown; table: TableDefinition },
): TableRepo<any> {
  const customs = customsOf(writes);
  const columns = new Columns(definition, tables, definition.name, 0, customs, rights);
  const keeper =
    rights === undefined || definition.rights === undefined
      ? undefined
      : new Keeper(columns, writes, rights);
  const { customFields } = definition;
  const anyCustom = [...tables.values()].some((table) => table.customFields);
  /** A filter or a sort on custom fields needs their definitions, read before. */
  const ready = async (options: unknown) => {
    if (anyCustom && (mentions(options) || mentions(only?.filter))) await customs.load();
  };
  const { shape } = columns;
  const { name } = definition;
  const t = quote(name);
  const row = definition.row as z.ZodType<Row>;
  const added = addedColumns(definition);
  const own = Object.keys(shape).filter((f) => !added.includes(f));
  const everyColumn = [...own, "createdAt", "updatedAt", "createdBy"];
  /** What a read gives of each row: its columns, null where a field is not the person's to read. */
  const cells = [...own, ...added].some((c) => rights?.field(columns, c) !== undefined)
    ? [...own, ...added].map((c) => `${columns.sql(c)} AS ${quote(c)}`).join(", ")
    : `${t}.*`;

  const read = (raw: Record<string, unknown>) => {
    const decoded = decodeRow(raw, row);
    for (const column of added) if (!(column in shape)) delete decoded[column];
    for (const column of Object.keys(decoded))
      if (column.startsWith("_sort")) delete decoded[column];
    return row.parse(decoded);
  };
  const withRelated = (raw: Record<string, unknown>, related: Loads, trash?: InTrash) => {
    const rows = related.take(raw);
    const { deletedAt, deletedBy } = raw;
    return {
      ...read(raw),
      ...(trash === undefined
        ? {}
        : { deletedAt: deletedAt === null ? null : new Date(String(deletedAt)), deletedBy }),
      ...rows,
    };
  };
  const needsTrash = (what: string) => {
    if (definition.trash === undefined) {
      throw new StackforgeError(
        "INVALID_INPUT",
        `${what} on \`${name}\` needs a \`trash\` in its table.`,
      );
    }
  };
  /** The conditions of a read: the filter, and which side of the trash. */
  const conditions = (filter: unknown, trash: InTrash | undefined): Sql[] => {
    if (trash !== undefined && only !== undefined) throw closed(name, "`trash`");
    if (trash !== undefined) {
      needsTrash("`trash`");
      if (trash !== "only" && trash !== "with")
        throw new StackforgeError("INVALID_INPUT", '`trash` is "only" or "with".');
    }
    const side =
      trash === undefined
        ? columns.live()
        : trash === "only"
          ? [`${columns.sql("deletedAt")} IS NOT NULL`]
          : [];
    return [
      ...(only === undefined
        ? []
        : [condition(new Columns(only.table, tables, name, 0, customs), only.filter)]),
      ...(filter === undefined ? [] : [condition(columns, filter)]),
      ...[...side, ...columns.readable()].map((sql) => ({ sql, params: [] })),
    ];
  };
  const where = (filter: unknown, trash?: InTrash, more: Sql[] = []): Sql => {
    const all = [...more, ...conditions(filter, trash)];
    return {
      sql: all.length === 0 ? "" : ` WHERE ${all.map((c) => c.sql).join(" AND ")}`,
      params: all.flatMap((c) => c.params),
    };
  };
  const withId = (id: string): Sql => ({ sql: `${columns.sql("id")} = ?`, params: [id] });
  /** The filter of a write on many rows, which must say which ones. */
  const chosen = (method: string, filter: unknown): Sql => {
    if (typeof filter !== "object" || filter === null || Object.keys(filter).length === 0) {
      throw new StackforgeError(
        "INVALID_INPUT",
        `${method} on \`${name}\` needs a \`where\`: an empty one would touch every row.`,
      );
    }
    return where(filter);
  };
  const values = (input: unknown) => {
    const parsed = row.parse(input) as Row;
    const { now, by } = stamp();
    const stored = own.map((f) => sqlParam(encode(parsed[f], shape[f])));
    return { parsed, stored, all: [...stored, now, now, by] as SqlValue[] };
  };
  /** The columns and values of the fields a patch names, each checked with its own schema. */
  const changes = (set: Record<string, unknown>) => {
    const names = Object.keys(set).filter((f) => set[f] !== undefined);
    const isCustom = (field: string) => customFields && field === "custom";
    for (const field of names) {
      columns.sql(field);
      if (!own.includes(field)) {
        throw new StackforgeError(
          "INVALID_INPUT",
          `\`${field}\` of \`${name}\` is kept by Stackforge.`,
        );
      }
      if (field === "id") {
        throw new StackforgeError("INVALID_INPUT", `The id of a row of \`${name}\` never changes.`);
      }
    }
    const params = names.map((f) => {
      if (isCustom(f)) return JSON.stringify(set[f]);
      const parsed = shape[f]!.safeParse(set[f]);
      if (!parsed.success) {
        throw new StackforgeError("INVALID_INPUT", `\`${f}\` of \`${name}\` is not valid.`, {
          issues: parsed.error.issues.map((i) => ({
            path: [f, ...(i.path as (string | number)[])],
            message: i.message,
          })),
        });
      }
      return sqlParam(encode(parsed.data, shape[f]));
    });
    return {
      sql: [...names, "updatedAt"]
        .map((c) => (isCustom(c) ? `"custom" = json_patch("custom", ?)` : `${quote(c)} = ?`))
        .join(", "),
      params: [...params, stamp().now] as SqlValue[],
    };
  };
  /**
   * A row to write whole, its custom fields checked; `kept`: it does not name them, so those the
   * row has stay as they are.
   */
  const whole = async (input: unknown, replaces: boolean) => {
    const given = (input as { custom?: Record<string, CustomValue | null> }).custom;
    if (!customFields) return { v: values(input), kept: false };
    if (typeof (given ?? {}) !== "object" || Array.isArray(given))
      throw invalid('`custom` is an object: `{ cf_k3v9x2ab: "North" }`.');
    const id = (input as Row).id;
    const there = replaces
      ? await select(writes, `SELECT "custom" FROM ${t} WHERE "id" = ?`, [id])
      : [];
    const before = JSON.parse(String(there[0]?.["custom"] ?? "{}")) as CustomValues;
    if (given === undefined)
      return { v: values({ ...(input as Row), custom: before }), kept: true };
    await customs.check(name, [given], before);
    return { v: values({ ...(input as Row), custom: filled(given) }), kept: false };
  };
  const insertion = `INSERT INTO ${t} (${everyColumn.map(quote).join(", ")}) VALUES (${everyColumn.map(() => "?").join(", ")})`;

  const untouched = (v: { stored: SqlValue[] }, hold: Hold | undefined): Set<string> => {
    if (hold === undefined) return new Set();
    if (!hold.write) throw keeper!.refused("change this row");
    return keeper!.untouched(hold, Object.fromEntries(own.map((f, i) => [f, v.stored[i]!])));
  };
  /**
   * The fields whose past is not the person's to read. That of a row deleted for good is only for
   * whoever reads every row and every field, as nothing is left to tell whose it was.
   */
  const unread = async (id: string): Promise<string[]> => {
    if (keeper === undefined) return [];
    const hold = await keeper.hold(id);
    if (hold?.read === true)
      return Object.entries(hold.fields).flatMap(([field, { read: seen }]) =>
        seen ? [] : [field],
      );
    if (hold === undefined && columns.readable().length === 0 && cells === `${t}.*`) return [];
    throw new StackforgeError("NOT_FOUND", `No row \`${id}\` in \`${name}\`.`);
  };

  const page = async (options: RowPageOptions<Row> = {}) => {
    await ready(options);
    const keys: SortKey[] = sortKeys(columns, options.orderBy);
    // Always a last key that no two rows share, so that no row is seen twice or missed.
    if (!keys.some((k) => k.name === "id"))
      keys.push({
        sql: columns.sql("id"),
        name: "id",
        desc: keys.at(-1)?.desc ?? false,
        nullable: false,
      });
    const limit = count("limit", options.limit ?? PAGE, 1, LIST_CAP);
    const from =
      options.after === undefined || options.after === null
        ? []
        : [afterSql(keys, readCursor(keys, options.after))];
    const w = where(options.where, options.trash, from);
    const extra = keys
      .filter((k) => k.as !== undefined)
      .map((k) => `, ${k.sql} AS ${quote(k.as!)}`);
    const related = loads(columns, options.with);
    const rows = await select(
      writes,
      `SELECT ${cells}${extra.join("")}${related.sql} FROM ${t}` +
        `${w.sql}${orderSql(keys)} LIMIT ${limit + 1}`,
      [...related.params, ...w.params],
    );
    const shown = rows.slice(0, limit);
    const last = shown.at(-1);
    const next =
      rows.length > limit && last !== undefined
        ? writeCursor(
            keys,
            keys.map((k) => sqlParam(last[k.as ?? k.name])),
          )
        : null;
    return { rows: shown.map((raw) => withRelated(raw, related, options.trash)), next };
  };

  return {
    fields: fieldsOf(definition, tables, writes, stamp),
    async get(id, options) {
      const found = await this.find(id, options);
      if (found === null) {
        throw new StackforgeError("NOT_FOUND", `No row \`${id}\` in \`${name}\`.`);
      }
      return found;
    },
    async find(id, options) {
      await ready(options);
      const related = loads(columns, options?.with);
      const w = where(undefined, options?.trash, [withId(id)]);
      const rows = await select(writes, `SELECT ${cells}${related.sql} FROM ${t}${w.sql} LIMIT 1`, [
        ...related.params,
        ...w.params,
      ]);
      return rows[0] === undefined ? null : withRelated(rows[0], related, options?.trash);
    },
    async list(options: ListOptions<Row> = {}) {
      await ready(options);
      const w = where(options.where, options.trash);
      const related = loads(columns, options.with);
      const order = orderSql(sortKeys(columns, options.orderBy));
      const limit =
        options.limit === undefined
          ? LIST_CAP + 1
          : count("limit", options.limit, 0, Number.MAX_SAFE_INTEGER);
      const rows = await select(
        writes,
        `SELECT ${cells}${related.sql} FROM ${t}${w.sql}${order} LIMIT ${limit}`,
        [...related.params, ...w.params],
      );
      if (options.limit === undefined && rows.length > LIST_CAP) {
        throw new StackforgeError(
          "TOO_LARGE",
          `\`${name}.list\` found more than ${LIST_CAP} rows: read them by \`page\`, go through them all with \`each\`, or give a \`limit\`.`,
        );
      }
      return rows.map((raw) => withRelated(raw, related, options.trash));
    },
    page,
    async *each(options = {}) {
      let after: string | null = null;
      do {
        const found: { rows: Row[]; next: string | null } = await page({
          ...options,
          limit: CHUNK,
          after,
        });
        yield* found.rows;
        after = found.next;
      } while (after !== null);
    },
    async search(text, options = {}) {
      const { search: fields } = definition;
      if (Object.keys(fields).length === 0) {
        throw new StackforgeError(
          "INVALID_INPUT",
          `\`${name}\` has no search: name its fields in the table, \`search: { title: 5 }\`.`,
        );
      }
      const filter = conditions(options.where, undefined);
      const found = await writes.search({
        table: name,
        fields,
        // Nobody types that much; a text pasted whole is searched by its beginning.
        text: text.slice(0, limits.search_text),
        limit: count("limit", options.limit ?? 20, 1, limits.search_limit),
        ...(options.typos === undefined ? {} : { typos: options.typos }),
        ...(filter.length === 0
          ? {}
          : {
              where: {
                sql: filter.map((c) => c.sql).join(" AND "),
                params: filter.flatMap((c) => c.params),
              },
            }),
      });
      if (found.hits.length === 0) return [];
      const related = loads(columns, options.with);
      const rows = await select(
        writes,
        `SELECT ${cells}${related.sql} FROM ${t} WHERE ${columns.sql("id")} IN (SELECT value FROM json_each(?))`,
        [...related.params, JSON.stringify(found.hits.map((hit) => hit.id))],
      );
      const byId = new Map(rows.map((raw) => [raw.id, raw]));
      const searched = Object.keys(fields).toSorted((a, b) => fields[b]! - fields[a]!);
      return found.hits.flatMap(({ id, approximate }) => {
        const raw = byId.get(id);
        // Deleted since the search.
        if (raw === undefined) return [];
        const texts = searched.map((field) => String(raw[field] ?? ""));
        return [
          { row: withRelated(raw, related), excerpt: excerptOf(texts, found.words), approximate },
        ];
      });
    },
    async count(filter, options) {
      await ready(filter);
      const w = where(filter, options?.trash);
      const rows = await select(writes, `SELECT COUNT(*) AS "n" FROM ${t}${w.sql}`, w.params);
      return Number(rows[0]?.n ?? 0);
    },
    async aggregate(options: AggregateOptions<Row>) {
      await ready(options);
      const { by = [], count: counted, where: filter, trash, ...functions } = options;
      const w = where(filter, trash);
      const wanted: { path: [string, string?]; sql: string }[] = by.map((field) => ({
        path: [field],
        sql: columns.sql(field),
      }));
      if (counted) wanted.push({ path: ["count"], sql: "COUNT(*)" });
      for (const [fn, fields] of Object.entries(functions)) {
        if (!["sum", "avg", "min", "max"].includes(fn)) {
          throw new StackforgeError("INVALID_INPUT", `aggregate has no \`${fn}\`.`);
        }
        for (const field of (fields ?? []) as string[])
          wanted.push({ path: [fn, field], sql: `${fn.toUpperCase()}(${columns.sql(field)})` });
      }
      if (wanted.length === by.length) {
        throw new StackforgeError(
          "INVALID_INPUT",
          "aggregate computes something: `count: true`, or `sum`, `avg`, `min`, `max` with fields.",
        );
      }
      const group = by.map((field) => columns.sql(field)).join(", ");
      const rows = await select(
        writes,
        `SELECT ${wanted.map((x, i) => `${x.sql} AS "_${i}"`).join(", ")} FROM ${t}${w.sql}` +
          (group === "" ? "" : ` GROUP BY ${group} ORDER BY ${group} LIMIT ${LIST_CAP + 1}`),
        w.params,
      );
      if (rows.length > LIST_CAP) {
        throw new StackforgeError(
          "TOO_LARGE",
          `aggregate on \`${name}\` found more than ${LIST_CAP} groups.`,
        );
      }
      return rows.map((raw) => {
        const out: Record<string, any> = {};
        for (const [i, { path }] of wanted.entries()) {
          const value = raw[`_${i}`] ?? null;
          const [head, field] = path;
          if (field === undefined) {
            const schema = shape[head];
            out[head] =
              head === "count" && !by.includes("count" as never)
                ? Number(value)
                : value === null || schema === undefined
                  ? value
                  : decode(value, schema);
          } else {
            const schema = head === "min" || head === "max" ? shape[field] : undefined;
            const empty = head === "sum" ? 0 : null;
            (out[head] ??= {})[field] =
              value === null ? empty : schema === undefined ? value : decode(value, schema);
          }
        }
        return out;
      }) as never;
    },
    async insert(input) {
      const { v } = await whole(input, false);
      const mark = writes.pending.length;
      writes.add({ sql: insertion, params: v.all });
      await keeper?.written([v.parsed.id], "insert", mark);
      return v.parsed as never;
    },
    async insertMany(inputs) {
      const mark = writes.pending.length;
      const customOf = (i: number) =>
        (inputs[i] as { custom?: Record<string, CustomValue | null> }).custom ?? {};
      if (customFields)
        await customs.check(
          name,
          inputs.map((_, i) => customOf(i)),
        );
      const all = inputs.map((input, i) =>
        values(customFields ? { ...input, custom: filled(customOf(i)) } : input),
      );
      // One JSON parameter for hundreds of rows: a statement binds 100 values at most.
      const given = everyColumn.map((_, i) => `value ->> ${i}`).join(", ");
      for (const rows of chunks(all.map((v) => JSON.stringify(v.all))))
        writes.add({
          sql: `INSERT INTO ${t} (${everyColumn.map(quote).join(", ")}) SELECT ${given} FROM json_each(?)`,
          params: [`[${rows.join()}]`],
        });
      await keeper?.written(
        all.map((v) => v.parsed.id),
        "insert",
        mark,
      );
      return all.map((v) => v.parsed) as never;
    },
    async update(input) {
      const hold = await keeper?.hold((input as Row).id);
      // As for a row that is not there: nothing changes.
      if (keeper !== undefined && hold?.read !== true) return values(input).parsed as never;
      const { v, kept } = await whole(input, true);
      const left = untouched(v, hold);
      const set = own.filter((c) => c !== "id" && !(kept && c === "custom") && !left.has(c));
      const mark = writes.pending.length;
      const w = where(undefined, undefined, [withId(v.parsed.id)]);
      writes.add({
        sql: `UPDATE ${t} SET ${[...set, "updatedAt"].map((c) => `${quote(c)} = ?`).join(", ")}${w.sql}`,
        params: [...set.map((c) => v.stored[own.indexOf(c)] ?? null), stamp().now, ...w.params],
      });
      await keeper?.written([v.parsed.id], "write", mark);
      return v.parsed as never;
    },
    async patch(id, set) {
      const current = await this.get(id);
      const hold = await keeper?.hold(id);
      if (hold?.write === false) throw keeper!.refused("change this row");
      for (const [field, { write }] of Object.entries(hold?.fields ?? {}))
        if (!write && (set as Record<string, unknown>)[field] !== undefined)
          throw keeper!.refused(`change its field \`${field}\``);
      const custom = customFields ? set.custom : undefined;
      const before = (current as unknown as { custom: CustomValues }).custom;
      if (custom !== undefined) await customs.check(name, [custom], before);
      const change = changes(set as Record<string, unknown>);
      // The whole row is checked too: a rule may bind two fields.
      const next = row.parse({
        ...current,
        ...defined(set as Record<string, unknown>),
        ...(custom === undefined ? {} : { custom: filled({ ...before, ...custom }) }),
      });
      if (change.params.length > 1) {
        const mark = writes.pending.length;
        writes.add({
          sql: `UPDATE ${t} SET ${change.sql} WHERE "id" = ?`,
          params: [...change.params, id],
        });
        await keeper?.written([id], "write", mark);
      }
      return next as never;
    },
    async updateMany({ where: filter, set }) {
      await ready(filter);
      if (customFields && set.custom !== undefined) await customs.check(name, [set.custom]);
      const w = chosen("updateMany", filter);
      const change = changes(set as Record<string, unknown>);
      const matched = await this.count(filter);
      if (matched > 0 && change.params.length > 1) {
        const named = Object.keys(defined(set as Record<string, unknown>));
        const guarded = Object.keys(definition.rights?.fields ?? {});
        await keeper?.all(
          w,
          "write",
          named.filter((f) => guarded.includes(f)),
        );
        const ids = (await keeper?.chosen(w)) ?? [];
        const mark = writes.pending.length;
        writes.add({
          sql: `UPDATE ${t} SET ${change.sql}${w.sql}`,
          params: [...change.params, ...w.params],
        });
        await keeper?.written(ids, "write", mark);
      }
      return matched;
    },
    async save(input) {
      const hold = await keeper?.hold((input as Row).id);
      if (hold?.write === false) throw keeper!.refused("change this row");
      const { v, kept } = await whole(input, true);
      const left = untouched(v, hold);
      const set = [
        ...own.filter((c) => c !== "id" && !(kept && c === "custom") && !left.has(c)),
        "updatedAt",
      ];
      const mark = writes.pending.length;
      writes.add({
        sql: `${insertion} ON CONFLICT ("id") DO UPDATE SET ${set.map((c) => `${quote(c)} = excluded.${quote(c)}`).join(", ")}`,
        params: v.all,
      });
      await keeper?.written([v.parsed.id], hold === undefined ? "insert" : "write", mark);
      return v.parsed as never;
    },
    async delete(id, options) {
      if (keeper !== undefined) {
        const hold = await keeper.hold(id);
        // As for a row that is not there: nothing to delete.
        if (hold?.read !== true) return;
        if (!hold.delete) throw keeper.refused("delete this row");
      }
      if (definition.trash === undefined || options?.forever === true)
        writes.add({ sql: `DELETE FROM ${t} WHERE "id" = ?`, params: [id] });
      else {
        const w = where(undefined, undefined, [withId(id)]);
        await bury(definition, tables, writes, stamp(), w);
      }
    },
    async deleteMany({ where: filter, forever }) {
      await ready(filter);
      const w = chosen("deleteMany", filter);
      const matched = await this.count(filter);
      if (matched === 0) return 0;
      await keeper?.all(w, "delete");
      if (definition.trash === undefined || forever === true)
        writes.add({ sql: `DELETE FROM ${t}${w.sql}`, params: w.params });
      else await bury(definition, tables, writes, stamp(), w);
      return matched;
    },
    async erase(id) {
      if (keeper !== undefined) {
        const hold = await keeper.hold(id);
        if (hold?.read !== true) return;
        if (!hold.delete) throw keeper.refused("erase this row");
      }
      await eraseFamily(tables, writes, [{ table: name, ids: [id] }], stamp().now);
    },
    async restore(id) {
      needsTrash("restore");
      const hold = await keeper?.hold(id);
      if (keeper !== undefined && hold?.read !== true)
        throw new StackforgeError("NOT_FOUND", `No row \`${id}\` in the trash of \`${name}\`.`);
      if (hold?.delete === false) throw keeper!.refused("restore this row");
      await unbury(definition, tables, writes, id);
      return this.get(id) as never;
    },
    async history(id, options = {}) {
      const closed = await unread(id);
      const found = await entries(columns, writes, id, {
        limit: count("limit", options.limit ?? PAGE, 1, LIST_CAP),
        before: options.before,
      });
      for (const { changes } of found)
        for (const field of closed) delete (changes as Record<string, unknown>)[field];
      return found as never;
    },
    async revert(id, { to }) {
      const closed = await unread(id);
      const hold = await keeper?.hold(id);
      const others = Object.values(hold?.fields ?? {}).some((f) => !f.write);
      if (hold?.write === false || others || closed.length > 0)
        throw keeper!.refused("put this row back as it was");
      const mark = writes.pending.length;
      await revert(columns, writes, id, to, stamp());
      await keeper?.written([id], hold === undefined ? "insert" : "write", mark);
      return this.get(id) as never;
    },
    async rights(ids) {
      const holds = await keeper?.holds(ids);
      const all = { write: true, delete: true, fields: {} };
      if (holds === undefined) return Object.fromEntries(ids.map((id) => [id, all]));
      return Object.fromEntries(
        [...holds].flatMap(([id, hold]) =>
          hold.read ? [[id, { write: hold.write, delete: hold.delete, fields: hold.fields }]] : [],
        ),
      );
    },
    async emptyTrash(filter) {
      needsTrash("emptyTrash");
      await ready(filter);
      const asked = filter === undefined ? { sql: "1", params: [] } : condition(columns, filter);
      const mine = [...columns.readable(), rights?.rule(columns, "delete") ?? "1"];
      const matching = { ...asked, sql: `${asked.sql} AND ${mine.join(" AND ")}` };
      return empty(definition, tables, writes, matching, (ids) => {
        writes.add(deletion(name, ids));
        return Promise.resolve(ids.length);
      });
    },
  };
}

function chunks(rows: string[]): string[][] {
  const out: string[][] = [];
  let size = 0;
  for (const text of rows) {
    const last = out.at(-1);
    if (last === undefined || last.length === CHUNK || size + text.length > CHUNK_TEXT) {
      out.push([text]);
      size = text.length;
    } else {
      last.push(text);
      size += text.length;
    }
  }
  return out;
}

function count(name: string, value: number, min: number, max: number): number {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new StackforgeError(
      "INVALID_INPUT",
      `\`${name}\` is a whole number from ${min} to ${max}.`,
    );
  }
  return value;
}

/** Whether a filter, a sort or a `with` names `custom`, at any depth. */
function mentions(options: unknown): boolean {
  if (Array.isArray(options)) return options.some(mentions);
  if (typeof options !== "object" || options === null || options instanceof Date) return false;
  return Object.entries(options).some(([key, value]) => key === "custom" || mentions(value));
}

/** The values of custom fields without the empty ones. */
const filled = (custom: Record<string, CustomValue | null>) =>
  Object.fromEntries(Object.entries(custom).filter(([, v]) => v !== null)) as CustomValues;

const defined = (set: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(set).filter(([, v]) => v !== undefined));
