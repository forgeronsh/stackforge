import { z } from "zod";

import type { CustomValues, FieldFilter, Person, RowPage, Where } from "./context.ts";
import { brand, type Branded } from "./definition.ts";
import { elementOf, isDate, shapeOf, storageOf, typeOf, unwrap } from "./runtime/codec.ts";

/*
 * A table: its name, the schema of a row and its indexes. The framework adds `createdAt`,
 * `updatedAt` and `createdBy` to every row; one host serves one Organization, so no
 * organization column is needed. The migration SQL comes from the table (`tableSql`), and the
 * context gives each table under its name (`{ deals }`), as a TableRepo.
 */

export const FRAMEWORK_COLUMNS = ["createdAt", "updatedAt", "createdBy"] as const;

/** What a trash adds: when and by whom the row was deleted, and with which one it comes back. */
export const TRASH_COLUMNS = ["deletedAt", "deletedBy", "deletedWith"] as const;

/** The columns of a table that its row schema does not name. */
export const addedColumns = (table: Pick<TableDefinition, "trash">): readonly string[] =>
  table.trash === undefined ? FRAMEWORK_COLUMNS : [...FRAMEWORK_COLUMNS, ...TRASH_COLUMNS];

type RowSchema = z.ZodType<{ id: string }>;

/** What `customFields: true` adds to a row. The definition of each field checks its value. */
const CustomSchema: z.ZodType<CustomValues> = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]),
);
type WithCustom<S> =
  S extends z.ZodObject<infer Shape, infer Config>
    ? z.ZodObject<Shape & { custom: z.ZodDefault<typeof CustomSchema> }, Config>
    : never;

/**
 * What happens to the rows that point at a deleted one: `restrict` refuses the deletion,
 * `cascade` deletes them too, `setNull` empties their field.
 */
export type OnDelete = "restrict" | "cascade" | "setNull";

/** The row a field points at: `one("companies", { by: "companyId" })`. */
export interface One<To extends string = string, By extends string = string> {
  readonly kind: "one";
  readonly to: To;
  readonly by: By;
  readonly onDelete: OnDelete;
}
/** The rows of another table whose `by` points here: `many("notes", { by: "dealId" })`. */
export interface Many<To extends string = string> {
  readonly kind: "many";
  readonly to: To;
  readonly by: string;
}
/** The rows linked here by a table of links: `many("labels", { through: "deal_labels" })`. */
export interface ManyThrough<To extends string = string> {
  readonly kind: "through";
  readonly to: To;
  readonly through: string;
  readonly from?: string | undefined;
  readonly target?: string | undefined;
}
export type Relation = One | Many | ManyThrough;

/**
 * The row of `to` whose id is in the field `by`. It is a foreign key: the database refuses an id
 * that no row has, whoever writes it. Tables are named, not imported, so that two modules may
 * point at each other. Deleting a row that others point at is refused, unless `onDelete` says so.
 */
export const one = <const To extends string, const By extends string>(
  to: To,
  options: { by: By; onDelete?: OnDelete },
): One<To, By> => ({
  kind: "one",
  to,
  by: options.by,
  onDelete: options.onDelete ?? "restrict",
});

/**
 * The other side of a `one`: the rows of `to` whose field `by` holds this row's id. With
 * `through`, the rows linked by a table that has a `one` to each side; when it has two to the
 * same table, `from` names its relation to this side and `target` the other.
 */
export function many<To extends string>(to: To, options: { by: string }): Many<To>;
export function many<To extends string>(
  to: To,
  options: { through: string; from?: string; target?: string },
): ManyThrough<To>;
export function many(
  to: string,
  options: { by?: string; through?: string; from?: string; target?: string },
): Many | ManyThrough {
  const { by, through, from, target } = options;
  return through === undefined
    ? { kind: "many", to, by: by! }
    : { kind: "through", to, through, from, target };
}

type Relations = Record<string, Relation>;

type Trash = { readonly days: number } | undefined;

/** Which rows a rule opens: a filter, whose relations are written as in any `where`. */
export type RightsFilter<Row, Rel = unknown> = {
  [F in Exclude<keyof Row, "custom"> & string]?: FieldFilter<Row[F]>;
} & { createdBy?: FieldFilter<string | null> } & {
  [R in Exclude<keyof Rel, keyof Row>]?: Record<string, unknown> | null;
} & {
  AND?: readonly RightsFilter<Row, Rel>[];
  OR?: readonly RightsFilter<Row, Rel>[];
  NOT?: RightsFilter<Row, Rel>;
};

/** All rows (`true`), none (`false`), or those of a filter. */
export type Right<Row, Rel = unknown> = (who: {
  person: Person;
}) => boolean | RightsFilter<Row, Rel>;

/**
 * Who reads and writes which rows of a table, and which of their fields. The framework applies it
 * to every read and write of the table that code makes for a person, relations, counts, sorts and
 * searches included: a query that forgets to filter shows nothing more. A job of the app has no
 * person, and is not held by it. The rules themselves look at every row.
 */
export interface TableRights<Row = any, Rel = any> {
  /** A row that is not read is as if it did not exist. */
  read: Right<Row, Rel>;
  /**
   * Which rows are changed, among those read; by default, all of them. The row must still answer
   * once it is changed: nobody gives a row a value that takes it out of their hands.
   */
  write?: Right<Row, Rel>;
  /** What a new row must answer; by default, `write`. */
  insert?: Right<Row, Rel>;
  /** By default, `write`. */
  delete?: Right<Row, Rel>;
  /**
   * The fields that not everyone who reads the row may read, or change (by default, whoever reads
   * them). They are nullable: null is what the others find, in the row, a filter, a sort or a sum.
   */
  fields?: {
    [F in keyof Row & string]?: { read?: Right<Row, Rel>; write?: Right<Row, Rel> };
  };
}

export interface TableOptions<
  S extends RowSchema,
  Rel extends Relations = Relations,
  T extends Trash = Trash,
  C extends true | undefined = true | undefined,
> {
  description?: string;
  row: S;
  indexes?: string[][];
  /**
   * Fields that no two rows share: `[["email"], ["teamId", "key"]]`. The database refuses the
   * second row, with CONFLICT. As in SQL, rows where one of the fields is null never clash.
   */
  unique?: (keyof z.output<S> & string)[][];
  /**
   * How rows point at each other: `{ company: one("companies", { by: "companyId" }), notes:
   * many("notes", { by: "dealId" }) }`. Reads load them with `with` and filter on them.
   */
  relations?: Rel;
  /**
   * Deleting a row puts it in a trash, for this many days: it leaves every read, `restore` brings
   * it back with what was deleted along with it (`onDelete: "cascade"`), and the host empties the
   * trash each night. Raw SQL (`db`) still sees the rows in the trash: filter on `deletedAt`.
   */
  trash?: T;
  /**
   * Erases each row for good this many days after the date in its field `after` (`createdAt`
   * without one), the night after, trash and history included: `{ days: 5 * 365, after: "leftAt" }`.
   * A row where the date is null stays. The admin of an Organization may choose another time. A
   * version that would so empty a part of a table waits for the admin to agree.
   */
  retain?: { days: number; after?: (keyof z.output<S> | "createdAt" | "updatedAt") & string };
  /**
   * The fields `search` looks in, and what a word found in each weighs: `{ title: 5, body: 1 }`.
   * The host keeps their index: no migration, and changing them needs none.
   */
  search?: { [K in keyof z.output<S> & string]?: number };
  /**
   * Lets the admins of an Organization add fields to the rows: `fields.define` gives them, and
   * each row holds their values in `custom`, by the id of the field. Filters and sorts take them:
   * `where: { custom: { cf_k3v9x2ab: "North" } }`. The `row` of the table is then yours with
   * `custom`: give it as the output of a query.
   */
  customFields?: C;
  /**
   * What code run for somebody who is no member may do here; without it, nothing. `insert` lets
   * it add rows. `read` is the filter that every read goes through, whatever the code asks, and
   * `columns` the only fields it gives, `id` with them: `{ public: { read: { published: true },
   * columns: ["title"] } }`. `guests` gives each guest their own rows, those whose field `own`
   * holds their id: they read, add and change them, and see no others.
   */
  outside?: {
    public?: {
      insert?: true;
      read?: Where<z.output<S>>;
      columns?: (keyof z.output<S> & string)[];
    };
    guests?: { own: keyof z.output<S> & string };
  };
  /**
   * The fields that hold the id of a person, or some in a list or an object: `about` when the row
   * is theirs (their favorites, their file), `mention` when it only names them (the assignee of
   * an issue). Who erases a person then erases the rows about them, and puts a former member where
   * others name them; the copy a person asks for is made of the same. Who created a row is a
   * mention without a word.
   */
  people?: { [K in keyof z.output<S> & string]?: PersonMark };
  /**
   * Keeps what each write changes, before and after, with who made it and in which action:
   * `true`, or `{ except: ["draft"], days: 730 }`. It is kept a year without `days`. The database
   * writes it down itself, so raw SQL (`db`) and cascades are in it too. Read it with `history`,
   * and put a row back with `revert`.
   */
  history?: true | { except?: (keyof z.output<S> & string)[]; days?: number };
}

/** What a field that holds a person says of its row. */
export type PersonMark = "about" | "mention";

/** `outside` of a table, as the runtime reads it. */
interface Outside {
  readonly public?: {
    readonly insert?: true;
    readonly read?: unknown;
    readonly columns?: readonly string[];
  };
  readonly guests?: { readonly own: string };
}

export type TableDefinition<
  S extends RowSchema = RowSchema,
  Rel extends Relations = Relations,
  T extends Trash = Trash,
  G extends TableRights | undefined = TableRights | undefined,
> = Branded & {
  readonly name: string;
  readonly row: S;
  readonly indexes: readonly (readonly string[])[];
  readonly unique: readonly (readonly string[])[];
  readonly relations: Readonly<Rel>;
  readonly trash: T;
  readonly retain: { readonly days: number; readonly after?: string } | undefined;
  readonly search: Readonly<Record<string, number>>;
  readonly customFields: boolean;
  readonly outside: Outside | undefined;
  readonly people: Readonly<Record<string, PersonMark>>;
  readonly history: { readonly except: readonly string[]; readonly days: number } | undefined;
  readonly rights: G;
  /**
   * The schema of a filter on these fields, for the input of a query: a page, Claude or a saved
   * view then sends what `where` takes. `input: z.object({ filter: deals.filter(["stage"]) })`.
   */
  filter(
    fields: readonly ((keyof z.output<S> | "createdAt" | "updatedAt" | "createdBy") & string)[],
  ): z.ZodType<Where<z.output<S>>>;
  /**
   * The schema of what `page` gives, for the output of a query; with the schema of each relation
   * it loads: `deals.pageOf({ company: Company.nullable() })`.
   */
  pageOf<R extends Record<string, z.ZodType> = {}>(
    relations?: R,
  ): z.ZodType<RowPage<z.output<S> & { [K in keyof R]: z.output<R[K]> }>>;
  /** Type only: the row this table holds. */
  readonly __row?: z.output<S>;
};

/**
 * `export const deals = table("deals", { description, row: Deal, indexes: [["stage"]] })`, and
 * `unique: [["reference"]]` for what no two rows may share. After the options, `rights` says who
 * reads and writes which rows: `{ read: ({ person }) => person.has("admin") || { ownerId: person.id } }`.
 */
export function table<
  S extends RowSchema,
  Rel extends Relations = {},
  T extends Trash = undefined,
  C extends true | undefined = undefined,
>(
  name: string,
  options: TableOptions<S, Rel, T, C>,
): TableDefinition<C extends true ? Extract<WithCustom<S>, RowSchema> : S, Rel, T, undefined>;
export function table<
  S extends RowSchema,
  Rel extends Relations = {},
  T extends Trash = undefined,
  C extends true | undefined = undefined,
>(
  name: string,
  options: TableOptions<S, Rel, T, C>,
  rights: TableRights<z.output<S>, Rel>,
): TableDefinition<C extends true ? Extract<WithCustom<S>, RowSchema> : S, Rel, T, TableRights>;
export function table(
  name: string,
  options: TableOptions<RowSchema>,
  rights?: TableRights,
): TableDefinition {
  const { row: given, ...literal } = options;
  const customFields = options.customFields === true;
  const row = customFields ? withCustom(name, given) : given;
  const { indexes = [], unique = [], relations = {}, trash } = options;
  const kept = options.history === true ? {} : options.history;
  const history =
    kept === undefined ? undefined : { except: kept.except ?? [], days: kept.days ?? 365 };
  if (trash !== undefined && !(Number.isInteger(trash.days) && trash.days >= 1))
    throw new TypeError(`The trash of \`${name}\` keeps rows a whole number of days, 1 or more.`);
  const search = (options.search ?? {}) as Record<string, number>;
  for (const [field, weight] of Object.entries(search)) {
    if (!Object.hasOwn(shapeOf(row) ?? {}, field))
      throw new TypeError(`The search of \`${name}\` names \`${field}\`, which it does not have.`);
    if (!(weight > 0 && weight <= 1000))
      throw new TypeError(`The search of \`${name}\` weighs \`${field}\` from 0 to 1,000.`);
  }
  if (history !== undefined && !(Number.isInteger(history.days) && history.days >= 1))
    throw new TypeError(`The history of \`${name}\` is kept a whole number of days, 1 or more.`);
  const retain = options.retain as { days: number; after?: string } | undefined;
  if (retain !== undefined) checkRetain(name, row, retain);
  const outside = options.outside as Outside | undefined;
  if ((outside?.public?.read === undefined) !== (outside?.public?.columns === undefined))
    throw new TypeError(
      `What \`${name}\` opens outside is \`read\` with \`columns\`, never one alone.`,
    );
  const opened = [...(outside?.public?.columns ?? []), ...Object.values(outside?.guests ?? {})];
  for (const column of opened)
    if (!Object.hasOwn(shapeOf(row) ?? {}, column))
      throw new TypeError(`\`${name}\` opens \`${column}\` outside, which it does not have.`);
  const people = (options.people ?? {}) as Record<string, PersonMark>;
  for (const [field, mark] of Object.entries(people)) {
    if (field === "id" || !Object.hasOwn(shapeOf(row) ?? {}, field))
      throw new TypeError(`The people of \`${name}\` are in \`${field}\`, which it does not have.`);
    // Two people erased would become the same former member.
    if (mark === "mention" && unique.some((fields) => (fields as string[]).includes(field)))
      throw new TypeError(
        `\`${field}\` of \`${name}\` is unique, so its row is \`about\` that person, not a \`mention\`.`,
      );
  }
  if (rights !== undefined) checkRights(name, row, search, rights);
  const schemas = {
    filter: (fields: readonly string[]) => filterSchema(name, row, fields, customFields) as never,
    pageOf: (loaded?: Record<string, z.ZodType>) =>
      z.object({
        rows: z.array(loaded === undefined ? row : z.object({ ...shapeOf(row), ...loaded })),
        next: z.string().nullable(),
      }) as never,
  };
  return brand(
    Object.freeze({
      name,
      row,
      indexes,
      unique,
      relations,
      trash,
      retain,
      search,
      customFields,
      outside,
      people,
      history,
      rights,
      ...schemas,
    }),
    {
      kind: "table",
      name,
      options: { name, ...literal },
      schemas: { row },
    },
  );
}

function checkRetain(
  name: string,
  row: RowSchema,
  { days, after = "createdAt" }: { days: number; after?: string },
): void {
  if (!(Number.isInteger(days) && days >= 1 && days <= 36_500))
    throw new TypeError(`\`${name}\` retains its rows a whole number of days, 1 to 36,500.`);
  if (after === "createdAt" || after === "updatedAt") return;
  const schema = shapeOf(row)?.[after];
  if (schema === undefined || !isDate(schema))
    throw new TypeError(
      `\`${name}\` retains its rows after \`${after}\`, which is not one of its dates (\`z.date()\`, \`z.iso.date()\` or \`z.iso.datetime()\`).`,
    );
}

function checkRights(
  name: string,
  row: RowSchema,
  search: Readonly<Record<string, number>>,
  rights: TableRights,
): void {
  const shape = shapeOf(row) ?? {};
  for (const field of Object.keys(rights.fields ?? {})) {
    const wrong = (why: string) =>
      new TypeError(`The rights of \`${name}\` on its field \`${field}\`: ${why}`);
    if (!Object.hasOwn(shape, field)) throw wrong("the table does not have it.");
    if (!unwrap(shape[field]!).nullable)
      throw wrong("make it nullable, since those who may not read it find null.");
    if (Object.hasOwn(search, field))
      throw wrong("take it out of `search`, where a word found would tell what it holds.");
  }
}

function withCustom(name: string, row: RowSchema): RowSchema {
  if (!(row instanceof z.ZodObject))
    throw new TypeError(`The row of \`${name}\`, which has custom fields, is a \`z.object\`.`);
  if ("custom" in row.shape)
    throw new TypeError(`The row of \`${name}\` names \`custom\`, where its custom fields go.`);
  return row.safeExtend({ custom: CustomSchema.default(() => ({})) }) as never;
}

/** A filter on custom fields, by id. The definition of each says what it is compared with. */
const CustomFilter = z.record(
  z.string().regex(/^cf_[a-z0-9]{8}$/),
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.strictObject({
      ...Object.fromEntries(
        ["ne", "gt", "gte", "lt", "lte"].map((o) => [
          o,
          z.union([z.string(), z.number(), z.boolean(), z.null()]).optional(),
        ]),
      ),
      ...Object.fromEntries(
        ["in", "notIn", "hasAny", "hasAll"].map((o) => [
          o,
          z
            .array(z.union([z.string(), z.number(), z.null()]))
            .max(1000)
            .optional(),
        ]),
      ),
      ...Object.fromEntries(
        ["contains", "startsWith", "has"].map((o) => [o, z.string().max(200).optional()]),
      ),
    }),
  ]),
);

/** A moment, or a day, as JSON carries it. */
const When = z.union([z.iso.datetime({ offset: true }), z.iso.date()]);

function filterSchema(
  table: string,
  row: z.ZodType,
  fields: readonly string[],
  custom: boolean,
): z.ZodType {
  const shape = shapeOf(row) ?? {};
  const base = z.strictObject(
    Object.fromEntries(
      fields.map((name) => {
        if (custom && name === "custom") return [name, CustomFilter.optional()];
        const schema = shape[name] ?? FRAMEWORK_SCHEMAS[name];
        if (schema === undefined) {
          throw new TypeError(
            `The filter of \`${table}\` names \`${name}\`, which it does not have.`,
          );
        }
        return [name, fieldFilter(table, name, schema).optional()];
      }),
    ),
  );
  return base.extend({ OR: z.array(base).max(20).optional(), NOT: base.optional() });
}

const FRAMEWORK_SCHEMAS: Record<string, z.ZodType> = {
  createdAt: z.date(),
  updatedAt: z.date(),
  createdBy: z.string().nullable(),
};

function fieldFilter(table: string, name: string, schema: z.ZodType): z.ZodType {
  const { core, nullable } = unwrap(schema);
  const element = elementOf(core);
  if (element !== undefined) {
    const many = z.array(element).max(1000).optional();
    return z.strictObject({ has: element.optional(), hasAny: many, hasAll: many });
  }
  if (storageOf(core) === "JSON") {
    throw new TypeError(
      `The filter of \`${table}\` cannot compare \`${name}\`: it holds an object.`,
    );
  }
  const type = typeOf(core);
  const one = type === "date" ? When : core;
  const value = nullable ? one.nullable() : one;
  const several = z.array(value).max(1000).optional();
  const compared = one.optional();
  return z.union([
    value,
    z.strictObject({
      ne: value.optional(),
      in: several,
      notIn: several,
      ...(type === "boolean" ? {} : { gt: compared, gte: compared, lt: compared, lte: compared }),
      ...(type === "string"
        ? { contains: z.string().max(200).optional(), startsWith: z.string().max(200).optional() }
        : {}),
    }),
  ]);
}
