import type { Person, RowRights } from "../context.ts";
import type { Right, TableDefinition, TableRights } from "../data.ts";
import { StackforgeError } from "../errors.ts";
import { Columns, invalid, quote, type Guard, type Sql, type Tables } from "./columns.ts";
import { select, type Writes } from "./database.ts";
import { condition } from "./filter.ts";
import type { SqlValue } from "@stackforge/contracts/host-api";

/*
 * The rights of a table (`rights`), as SQL conditions that every read and write goes through. A
 * rule is asked once for the person of the call. Its filter sees every row and every field: a
 * rule that reads another table would otherwise depend on the rights of that one.
 */

type RowRule = "read" | "write" | "insert" | "delete";

export class Rights implements Guard {
  readonly #tables: Tables;
  readonly #person: () => Person;
  readonly #answers = new Map<Right<any, any>, unknown>();

  constructor(tables: Tables, person: () => Person) {
    this.#tables = tables;
    this.#person = person;
  }

  row(columns: Columns): string | undefined {
    return this.rule(columns, "read");
  }

  field(columns: Columns, name: string): string | undefined {
    return this.#sql(columns, columns.table.rights?.fields?.[name]?.read);
  }

  /** The condition of a rule on rows; undefined when it holds for all. */
  rule(columns: Columns, rule: RowRule): string | undefined {
    const { rights } = columns.table;
    if (rights === undefined) return undefined;
    return this.#sql(columns, rights[rule] ?? (rule === "read" ? undefined : rights.write));
  }

  /** The condition for changing a field: its own, or that for reading it. */
  fieldWrite(columns: Columns, name: string): string | undefined {
    const rights = columns.table.rights?.fields?.[name];
    return this.#sql(columns, rights?.write ?? rights?.read);
  }

  /**
   * Raw SQL goes through no rule: it does not reach the tables that have some, nor what the host
   * keeps of their rows in tables of its own (their history, the text of their search).
   */
  readonly checkSql = (sql: string): void => {
    for (const { name, rights } of this.#tables.values()) {
      if (rights === undefined) continue;
      if (new RegExp(`(?<![\\w$])(?:${escaped(name)}(?![\\w$])|_sf_)`, "i").test(sql))
        throw new StackforgeError(
          "FORBIDDEN",
          `\`${name}\` has rights, which raw SQL would go around: read and write it by its table, \`${name}.list(...)\`.`,
        );
    }
  };

  #sql(columns: Columns, right: Right<any, any> | undefined): string | undefined {
    if (right === undefined) return undefined;
    if (!this.#answers.has(right)) this.#answers.set(right, right({ person: this.#person() }));
    const answer = this.#answers.get(right);
    if (answer === true) return undefined;
    if (answer === false) return "0";
    const { table, tables, alias, depth } = columns;
    if (typeof answer !== "object" || answer === null || Object.keys(answer).length === 0)
      throw new StackforgeError(
        "INTERNAL",
        `A right of \`${table.name}\` gives true, false or a filter that is not empty.`,
      );
    return inline(condition(new Columns(table, tables, alias, depth), answer));
  }
}

const escaped = (name: string) => name.replaceAll(/[$()*+.?[\\\]^{|}]/g, "\\$&");

/**
 * A condition with its values written in it: it stands wherever a column does, many times in a
 * statement that binds 100 values at most.
 */
function inline({ sql, params }: Sql): string {
  let next = 0;
  const text = sql.replaceAll(/'(?:[^']|'')*'|"(?:[^"]|"")*"|\?/g, (found) =>
    found === "?" ? literal(params[next++] ?? null) : found,
  );
  return `(${text})`;
}

function literal(value: SqlValue): string {
  if (value === null) return "NULL";
  if (typeof value === "number") {
    if (Number.isFinite(value)) return String(value);
  } else if (typeof value === "string" && !value.includes("\0"))
    return `'${value.replaceAll("'", "''")}'`;
  throw invalid("A right compares with a text, a number, a boolean or a date.");
}

/** What the person may do with a row, and the values its guarded fields hold. */
export interface Hold extends RowRights {
  readonly read: boolean;
  readonly stored: Readonly<Record<string, SqlValue>>;
}

/** The checks around the writes of a table that has rights. */
export class Keeper {
  readonly #table: TableDefinition;
  readonly #writes: Writes;
  readonly #rights: Rights;
  readonly #columns: Columns;
  readonly #fields: readonly string[];

  constructor(columns: Columns, writes: Writes, rights: Rights) {
    this.#columns = columns;
    this.#table = columns.table;
    this.#writes = writes;
    this.#rights = rights;
    this.#fields = Object.keys((this.#table.rights as TableRights).fields ?? {});
  }

  refused(what: string): StackforgeError {
    return new StackforgeError(
      "FORBIDDEN",
      `The rights of \`${this.#table.name}\` do not let you ${what}.`,
    );
  }

  /** What is held of these rows, in the trash or not, by id; a row that is not there is not. */
  async holds(ids: readonly string[]): Promise<Map<string, Hold>> {
    const { name } = this.#table;
    const t = quote(name);
    const is = (sql: string | undefined) => (sql === undefined ? "1" : `(${sql}) IS TRUE`);
    const rows = ["read", "write", "delete"] as const;
    const wanted = [
      ...rows.map((rule) => is(this.#rights.rule(this.#columns, rule))),
      ...this.#fields.flatMap((field) => [
        is(this.#rights.field(this.#columns, field)),
        is(this.#rights.fieldWrite(this.#columns, field)),
        `${t}.${quote(field)}`,
      ]),
    ];
    const found = await select(
      this.#writes,
      `SELECT ${t}."id" AS "id", ${wanted.map((sql, i) => `${sql} AS "_${i}"`).join(", ")}` +
        ` FROM ${t} WHERE ${t}."id" IN (SELECT value FROM json_each(?))`,
      [JSON.stringify(ids)],
    );
    return new Map(
      found.map((row) => {
        const yes = (i: number) => Number(row[`_${i}`]) === 1;
        const read = yes(0);
        const at = (i: number) => rows.length + i * 3;
        const fields = this.#fields.map((field, i) => {
          const seen = read && yes(at(i));
          return [field, { read: seen, write: read && yes(1) && yes(at(i) + 1) }] as const;
        });
        return [
          String(row["id"]),
          {
            read,
            write: read && yes(1),
            delete: read && yes(2),
            fields: Object.fromEntries(fields),
            stored: Object.fromEntries(
              this.#fields.map((field, i) => [field, row[`_${at(i) + 2}`] as SqlValue]),
            ),
          },
        ];
      }),
    );
  }

  async hold(id: string): Promise<Hold | undefined> {
    return (await this.holds([id])).get(id);
  }

  /**
   * Of the guarded fields of a row given whole, those to leave as they are: a row read without
   * its salary, then saved, keeps it. Refuses a new value for a field that is not theirs.
   */
  untouched(hold: Hold, given: Readonly<Record<string, SqlValue>>): Set<string> {
    const kept = new Set<string>();
    for (const field of this.#fields) {
      const { read, write } = hold.fields[field]!;
      if (read && write) continue;
      const value = given[field] ?? null;
      const same = read ? value === (hold.stored[field] ?? null) : value === null;
      if (same) kept.add(field);
      else if (!write) throw this.refused(`change its field \`${field}\``);
    }
    return kept;
  }

  /** Refuses a change to rows of which some are not theirs to change. */
  async all(where: Sql, rule: "write" | "delete", fields: readonly string[] = []): Promise<void> {
    const conditions = [
      this.#rights.rule(this.#columns, rule),
      ...fields.map((field) => this.#rights.fieldWrite(this.#columns, field)),
    ].filter((sql) => sql !== undefined);
    if (conditions.length === 0) return;
    const rows = await select(
      this.#writes,
      `SELECT COUNT(*) AS "n" FROM ${quote(this.#table.name)}${where.sql}` +
        ` AND (${conditions.join(" AND ")}) IS NOT TRUE`,
      where.params,
    );
    const n = Number(rows[0]?.["n"] ?? 0);
    if (n > 0)
      throw this.refused(`${rule === "write" ? "change" : "delete"} ${n} of the rows that match`);
  }

  /** The ids of the rows that match, when the rows must be looked at once they are changed. */
  async chosen(where: Sql): Promise<string[]> {
    if (this.#rights.rule(this.#columns, "write") === undefined) return [];
    const rows = await select(
      this.#writes,
      `SELECT ${quote(this.#table.name)}."id" AS "id" FROM ${quote(this.#table.name)}${where.sql}`,
      where.params,
    );
    return rows.map((row) => String(row["id"]));
  }

  /** Once rows are written: takes the writes since `mark` back when one breaks a rule. */
  async written(ids: readonly string[], rule: "write" | "insert", mark: number): Promise<void> {
    const t = quote(this.#table.name);
    const row = this.#rights.rule(this.#columns, rule);
    const checks: [sql: string, what: string][] = [];
    if (row !== undefined)
      checks.push([
        `(${row}) IS NOT TRUE`,
        rule === "insert" ? "add this row" : "give a row these values",
      ]);
    if (rule === "insert")
      for (const field of this.#fields) {
        const write = this.#rights.fieldWrite(this.#columns, field);
        if (write !== undefined)
          checks.push([
            `(${t}.${quote(field)} IS NOT NULL AND (${write}) IS NOT TRUE)`,
            `fill its field \`${field}\``,
          ]);
      }
    if (checks.length === 0 || ids.length === 0) return;
    const [found] = await select(
      this.#writes,
      `SELECT ${checks.map(([sql], i) => `MAX(${sql}) AS "_${i}"`).join(", ")} FROM ${t}` +
        ` WHERE ${t}."id" IN (SELECT value FROM json_each(?))`,
      [JSON.stringify(ids)],
    );
    const broken = checks.find((_, i) => Number(found?.[`_${i}`] ?? 0) === 1);
    if (broken === undefined) return;
    this.#writes.undoTo(mark);
    throw this.refused(broken[1]);
  }
}
