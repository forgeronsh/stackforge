import type {
  AiEvent,
  AiMessage,
  AiSettingsPatch,
  OpArgs,
  OpName,
  OpResult,
} from "@stackforge/contracts/host-api";
import type { Kysely } from "kysely";
import type { ReactNode } from "react";
import type { z } from "zod";

import type { Sealed } from "./sealed.ts";
import type { FlagDefinition, SettingDefinition } from "./setting.ts";

/*
 * What the code of an action, query, job or handler receives as its second argument. It is
 * destructured (`{ greetings, clock, events }`): only the names read are built, and a name that
 * is neither a built-in, a table nor a service of the app throws at once with a clear message.
 * A client tied to a Trust permission (`mail` needs `email.send`) exists only when app.ts asks
 * for the permission: the code says what it does, app.ts says why.
 */

export interface Clock {
  now(): Date;
  /** `now` minus `days` whole days. */
  daysAgo(days: number): Date;
  /** `now` plus `days` whole days. */
  addDays(days: number): Date;
}

export interface Ids {
  /** A new id, `<prefix>_<random>`: `ids.next("dl")` gives `dl_k3v9...`. */
  next(prefix: string): string;
}

export type LogLevel = "debug" | "info" | "warn" | "error";
/**
 * The app's log. Each line is kept by the host with the run that wrote it (the request, the job),
 * who it was for and what it did: `stackforge logs <app>`. `console.log` ends there too. The value
 * of a secret, and a field named `password`, `token` or alike, are taken out.
 */
export interface Logger {
  debug(message: string, fields?: Record<string, unknown>): void;
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
}

/** What the host cannot see by itself: how long a piece of the app's own work takes, how often. */
export interface AppTelemetry {
  /** Times `body` under `name`, shown in the trace of the run (`stackforge logs <app> --run`). */
  trace<T>(name: string, body: () => Promise<T> | T): Promise<T>;
  /** Adds to a counter of the app (`orders.created`), read with `stackforge metrics <app>`. */
  count(name: string, n?: number): void;
}

/** Who the call acts for, as the host's front door said (never what the app claims). */
export interface Person {
  /** `app`: another app that calls an operation by itself; `id` is its id, and nobody is behind it. */
  readonly kind: "user" | "job" | "app" | "none";
  readonly id: string;
  /** The name to show; null for a job or a request without a person. */
  readonly name: string | null;
  /** The teams of the person (`sales`); what decided their levels. */
  readonly teams: readonly string[];
  /** `fr-FR`, `Europe/Paris`: null when the person set none. */
  readonly locale: string | null;
  readonly timeZone: string | null;
  /** Access levels this person holds in the app: built-in (read, write, delete, admin) and the app's own. */
  readonly levels: readonly string[];
  has(level: string): boolean;
  /**
   * What the person chose in this app (a view, filters): JSON of 64 KiB at most, kept by the
   * host for this person only. `get` gives null until something is stored; `put(null)` forgets.
   */
  readonly preferences: {
    get<T = unknown>(): Promise<T | null>;
    put(value: unknown): Promise<void>;
  };
}

/**
 * Who calls, a member or not. `person` is a member, or a job of the app. For a visitor it is
 * `none`; for a machine (a program with a key of its own) reading it is refused, so that nothing
 * is ever written in the name of a person who did not ask.
 */
export interface CallerInfo {
  readonly kind: Person["kind"] | "anyone" | "guest" | "machine";
  /** For a `guest`, their id in this app. For `anyone`, a name the host gives them for the day: not who they are, but not twice counted. For `machine`, its `mch_` id. */
  readonly id: string;
  readonly levels: readonly string[];
  has(level: string): boolean;
  /**
   * What the link they came with opens (`ctx.guests.link`): the parameters of `page`. Refused with
   * `UNAUTHENTICATED` to whoever holds no link to this page, or one that ended.
   */
  link(page: string): Readonly<Record<string, string>>;
}

/** A person of the Organization as an app sees them: never an address (mail them with `{ person }`). */
export interface DirectoryPerson {
  readonly id: string;
  readonly kind: "member" | "guest";
  readonly name: string;
  readonly avatar: string | null;
  readonly locale: string | null;
  readonly timeZone: string | null;
  /** Present when app.ts asks for `directory.teams.read`. */
  readonly teams?: readonly string[];
}

/** The people and teams of the Organization; needs `directory.members.read` in app.ts. */
export interface Directory {
  /** The people with these ids, in order; ids unknown or disabled are left out. */
  get(ids: readonly string[]): Promise<DirectoryPerson[]>;
  /** One person, or null. */
  find(id: string): Promise<DirectoryPerson | null>;
  /** People whose name has words starting with each word of `query`, by name (20, at most 50). */
  search(query?: string, options?: { team?: string; limit?: number }): Promise<DirectoryPerson[]>;
  /** Every team with its number of people; needs `directory.teams.read`. */
  teams(): Promise<{ id: string; name: string; members: number }[]>;
}

type Admin<O extends OpName> = Promise<OpResult<O>>;

/**
 * The Administration of the Organization (P2-14), for the system app that Forgeron seals with
 * the system permissions: members and teams (`system.members.manage`), who gets which role in
 * each app (`system.roles.manage`), the versions of the apps (`system.apps.manage`) and the
 * audit of every app (`system.audit.read`). The server also checks the rights of the person who
 * acts. Results are as host-api/1 writes them. An app is named by its label (`notes`).
 */
export interface Administration {
  readonly members: {
    list(): Admin<"admin.members.list">;
    /** Mails the address a link valid 7 days; the admin never sees it. */
    invite(email: string, teams?: readonly string[]): Admin<"admin.members.invite">;
    setDisabled(person: string, disabled: boolean): Admin<"admin.members.set_disabled">;
    /** Withdraws a waiting invitation: its link stops working. */
    cancelInvitation(invitation: string): Admin<"admin.members.cancel_invitation">;
    /** Mails a new link, valid 7 days, in place of the first one. */
    renewInvitation(invitation: string): Admin<"admin.members.renew_invitation">;
    /** Ends every session of a person, on every device. */
    signOut(person: string): Admin<"admin.members.sign_out">;
  };
  readonly teams: {
    list(): Admin<"admin.teams.list">;
    /** Creates the team, or renames it. */
    put(id: string, name: string): Admin<"admin.teams.put">;
    /** Deletes the team: its people stay, what it opened closes. */
    delete(id: string): Admin<"admin.teams.delete">;
    setMember(team: string, person: string, member: boolean): Admin<"admin.teams.set_member">;
  };
  /** The ways to sign in besides a passkey and a mailed code, which always work. */
  readonly signIn: {
    get(): Admin<"admin.sign_in.get">;
    set(methods: { forgeron: boolean }): Admin<"admin.sign_in.set">;
  };
  /** The assistants people connected to the Organization's MCP address. */
  readonly assistants: {
    list(): Admin<"admin.assistants.list">;
    /** Ends one: it stops working at once. */
    disconnect(connection: string): Admin<"admin.assistants.disconnect">;
  };
  readonly apps: {
    list(): Admin<"admin.apps.list">;
    /**
     * Gives `everyone`, `team:<id>` or `person:<id>` a role (`{ kind: "profile", profile }`),
     * levels, all or none; `until` (an ISO time) ends it by itself.
     */
    setAccess(
      app: string,
      subject: string,
      grant: OpArgs<"admin.apps.set_access">["grant"],
      until?: string,
    ): Admin<"admin.apps.set_access">;
    versions(app: string): Admin<"admin.apps.versions">;
    /** What the admins ask of every version that installs here. */
    trust(): Admin<"admin.trust.get">;
    setTrust(
      onlyTrusted: boolean,
      officialBuildsOnly?: boolean,
      isolation?: { on: boolean; allow: string[] },
    ): Admin<"admin.trust.set">;
    /** Every installed version, checked against Forgeron's latest revocation list. */
    checkTrust(): Admin<"admin.trust.check">;
    approve(app: string): Admin<"admin.apps.approve">;
    decline(app: string): Admin<"admin.apps.decline">;
    rollback(
      app: string,
      to: string,
      restore?: "code-only" | "before-migration",
    ): Admin<"admin.apps.rollback">;
    /** The app's own secrets (the Vault): whether each is set, when and by whom; never a value. */
    secrets(app: string): Admin<"admin.secrets.list">;
    /** Seals a value for a secret the app declares. It is never shown again. */
    setSecret(app: string, name: string, value: string): Admin<"admin.secrets.set">;
    deleteSecret(app: string, name: string): Admin<"admin.secrets.delete">;
  };
  readonly marketplace: {
    list(): Admin<"admin.marketplace.list">;
    install(app: string): Admin<"admin.marketplace.install">;
    request(app: string, note?: string): Admin<"admin.marketplace.request">;
    dismiss(app: string): Admin<"admin.marketplace.dismiss">;
  };
  /** What an app logged, run by run; its counters and durations; its errors, grouped. */
  readonly logs: {
    search(
      app: string,
      filter?: Omit<OpArgs<"admin.logs.search">, "app">,
    ): Admin<"admin.logs.search">;
    run(app: string, run: string): Promise<OpResult<"admin.logs.run">["detail"]>;
  };
  metrics(
    app: string,
    filter?: Omit<OpArgs<"admin.metrics.get">, "app">,
  ): Admin<"admin.metrics.get">;
  errors(app: string): Admin<"admin.errors.list">;
  /** What an app may use here, and what it used. */
  readonly quotas: {
    get(app: string): Admin<"admin.quotas.get">;
    /** Limits the app; `null` goes back to the platform's own limit. */
    set(
      app: string,
      name: OpArgs<"admin.quotas.set">["name"],
      limit: number | null,
    ): Admin<"admin.quotas.set">;
  };
  /** The sites that may show the `embed` pages of an app in a frame. */
  readonly embeds: {
    get(app: string): Admin<"admin.embeds.get">;
    /** Replaces the list of origins (`https://www.example.com`). */
    set(app: string, sites: string[]): Admin<"admin.embeds.set">;
  };
  /** The addresses the apps no longer write to: they do not exist, or their owner complained. */
  readonly mail: {
    blocked(filter?: OpArgs<"admin.mail.blocked">): Admin<"admin.mail.blocked">;
    /** Lets the apps write to it again; false when it was not blocked. */
    unblock(email: string): Promise<boolean>;
  };
  readonly audit: {
    search(filter?: OpArgs<"admin.audit.search">): Admin<"admin.audit.search">;
  };
  /** The Organization's AI: who serves its models, with which key, and what may be spent. */
  readonly ai: {
    /** The settings; of a key, only whether it is set. */
    get(): Admin<"admin.ai.get">;
    /** Changes what it names. A source without `key` keeps its key, one left out loses it. */
    set(patch: AiSettingsPatch): Admin<"admin.ai.set">;
    /** What a month cost (`2026-12`, this one by default), by app, person and model. */
    usage(month?: string): Admin<"admin.ai.usage">;
  };
}

type Scalar = string | number | bigint | boolean | Date;

/** What a field may be compared with. Only a list has `has`, only a text has `contains`. */
export type FieldFilter<V> =
  NonNullable<V> extends readonly (infer E)[]
    ? V | { has?: E; hasAny?: readonly E[]; hasAll?: readonly E[] }
    : NonNullable<V> extends Scalar
      ?
          | V
          | ({
              eq?: V;
              /** Another value, or none. */
              ne?: V;
              in?: readonly V[];
              /** None of these values, or none at all. */
              notIn?: readonly V[];
            } & (NonNullable<V> extends boolean
              ? unknown
              : {
                  gt?: NonNullable<V>;
                  gte?: NonNullable<V>;
                  lt?: NonNullable<V>;
                  lte?: NonNullable<V>;
                }) &
              (NonNullable<V> extends string
                ? {
                    /** These letters, whatever the accents and the capitals. */
                    contains?: string;
                    startsWith?: string;
                  }
                : unknown))
      : V;

export type CustomValue = string | number | boolean | string[];
/** The values of the custom fields of a row, by the id of the field: `{ cf_k3v9x2ab: "North" }`. */
export type CustomValues = Record<string, CustomValue>;
/** Whether a type is that of `custom` in a table with `customFields`. */
type IsCustom<V> = [V] extends [CustomValues] ? ([CustomValues] extends [V] ? true : false) : false;

/** `{ cf_k3v9x2ab: "North" }`, `{ cf_k3v9x2ab: { in: ["North", "South"] } }`; null: no value. */
export type CustomWhere = Record<
  string,
  | CustomValue
  | null
  | {
      eq?: CustomValue | null;
      ne?: CustomValue | null;
      in?: readonly (string | number | null)[];
      notIn?: readonly (string | number | null)[];
      gt?: string | number;
      gte?: string | number;
      lt?: string | number;
      lte?: string | number;
      contains?: string;
      startsWith?: string;
      has?: string;
      hasAny?: readonly string[];
      hasAll?: readonly string[];
    }
>;

/** A row to insert: what `custom` holds may be left out. */
export type NewRow<Row> = 0 extends 1 & Row
  ? Row
  : Row extends { custom: infer V }
    ? IsCustom<V> extends true
      ? Omit<Row, "custom"> & { custom?: Record<string, CustomValue | null> | undefined }
      : Row
    : Row;
/** The fields to change. In `custom`, those named only, and null empties one. */
export type RowChange<Row> = Partial<Omit<NewRow<Row>, "id">>;

/** The fields the framework adds to every row. */
interface FrameworkFields {
  createdAt: Date;
  updatedAt: Date;
  createdBy: string | null;
}
type Stored<Row> = Row & Omit<FrameworkFields, keyof Row>;
type FieldOf<Row> = keyof Stored<Row> & string;

/**
 * Which rows: `{ stage: "new", amount: { gte: 1000 }, OR: [{ ownerId: me }, { ownerId: null }] }`.
 * A relation filters on the rows it gives: `company: { country: "FR" }`, `notes: { none: {} }`.
 * Every condition holds. A field set to undefined is refused, as it would match every row.
 */
export type Where<Row, Rel = unknown> = {
  [F in FieldOf<Row>]?: F extends "custom"
    ? IsCustom<Stored<Row>[F]> extends true
      ? CustomWhere
      : FieldFilter<Stored<Row>[F]>
    : FieldFilter<Stored<Row>[F]>;
} & {
  [R in Exclude<keyof Rel, keyof Row>]?: Rel[R] extends { kind: "one"; to: infer To }
    ? WhereIn<To> | null
    : Rel[R] extends { to: infer To }
      ? { some?: WhereIn<To>; none?: WhereIn<To> }
      : never;
} & {
  AND?: readonly Where<Row, Rel>[];
  OR?: readonly Where<Row, Rel>[];
  NOT?: Where<Row, Rel>;
};

/**
 * The order of the rows, first key first: `{ closeAt: "asc", name: "a-z" }`. `a-z` and `z-a` sort
 * a text as a dictionary does, without accents or capitals. Rows without a value come last.
 * A custom field is named in `custom`: `{ custom: { cf_k3v9x2ab: "desc" } }`.
 */
export type OrderBy<Row> = {
  [F in FieldOf<Row>]?: F extends "custom"
    ? IsCustom<Stored<Row>[F]> extends true
      ? Record<string, Direction>
      : Direction
    : Direction;
};
type Direction = "asc" | "desc" | "a-z" | "z-a";

/**
 * The relations to load with each row, in the same query: `{ company: true, notes: { limit: 3,
 * orderBy: { createdAt: "desc" }, with: { author: true } } }`. The row a `one` points at only
 * takes `with`. More than 1,000 rows for one relation are refused without a `limit`.
 */
export type With<Rel = unknown> = unknown extends Rel
  ? { [relation: string]: boolean | RelatedOptions | undefined }
  : {
      [R in keyof Rel]?: Rel[R] extends { kind: infer Kind; to: infer To }
        ?
            | boolean
            | undefined
            | (Kind extends "one"
                ? { with?: With<RelIn<To>> }
                : RelatedOptions<RowIn<To>, RelIn<To>>)
        : never;
    };
export interface RelatedOptions<Row = any, Rel = unknown> {
  where?: Where<Row, Rel> | undefined;
  orderBy?: OrderBy<Row> | undefined;
  limit?: number | undefined;
  with?: With<Rel> | undefined;
}

/**
 * The tables of the app, by name: `stackforge dev` and `stackforge build` fill it in the
 * `stackforge.d.ts` they write. Each table of the context then has the type of its rows.
 */
export interface AppTables {}

/** The connectors of app.ts, by name: filled as `AppTables` is. */
export interface AppConnectors {}

export type RowIn<T> = T extends keyof AppTables
  ? AppTables[T] extends { readonly row: infer S extends z.ZodType<{ id: string }> }
    ? z.output<S>
    : any
  : any;
type RelIn<T> = T extends keyof AppTables
  ? AppTables[T] extends { readonly relations: infer Rel }
    ? Rel
    : unknown
  : unknown;
type WhereIn<T> = T extends keyof AppTables ? Where<RowIn<T>, RelIn<T>> : Record<string, unknown>;

/** The options of one relation in a `with`. */
type Inner<W> = W extends { with: infer Deeper } ? Deeper : {};

/** A row with the relations that `with` asked for. */
export type Loaded<Row, Rel, W> = Row &
  (unknown extends Rel
    ? { [R in keyof W]: any }
    : {
        [R in keyof W & keyof Rel as W[R] extends false | undefined ? never : R]: Rel[R] extends {
          kind: infer Kind;
          to: infer To;
        }
          ? Kind extends "one"
            ? Loaded<RowIn<To>, RelIn<To>, Inner<W[R]>> | EmptyLink<Row, Rel[R]>
            : Loaded<RowIn<To>, RelIn<To>, Inner<W[R]>>[]
          : never;
      });
/**
 * `null` when the field that points may be empty, or when the row it points at may be in a trash
 * or closed to the person (`rights`): the database keeps the others true.
 */
type EmptyLink<Row, Link> = Link extends { by: infer By extends keyof Row; to: infer To }
  ? undefined extends Row[By]
    ? null
    : null extends Row[By]
      ? null
      : To extends keyof AppTables
        ? AppTables[To] extends { readonly trash: undefined; readonly rights: undefined }
          ? never
          : null
        : null
  : null;
type Dates<X> = X extends InTrash ? Trashed : unknown;
/** Refuses the names that are not relations, which an inferred type lets through. */
type Only<W, Rel> = unknown extends Rel ? W : W & { [K in Exclude<keyof W, keyof Rel>]: never };

/** In a table with a `trash`: the deleted rows only, or with the others. By default, none. */
export type InTrash = "only" | "with";
/** What a row read with `trash` also says. */
export interface Trashed {
  deletedAt: Date | null;
  deletedBy: string | null;
}

export interface ListOptions<Row, Rel = unknown, W = With<Rel>, X = InTrash> {
  trash?: X | undefined;
  with?: Only<W, Rel> | undefined;
  where?: Where<Row, Rel> | undefined;
  orderBy?: OrderBy<Row> | undefined;
  /** Without it, more than 1,000 rows are refused: use `page` or `each`. */
  limit?: number | undefined;
}

export interface RowPageOptions<Row, Rel = unknown, W = With<Rel>, X = InTrash> {
  trash?: X | undefined;
  with?: Only<W, Rel> | undefined;
  where?: Where<Row, Rel> | undefined;
  orderBy?: OrderBy<Row> | undefined;
  /** Rows of a page, 1 to 1,000; default 50. */
  limit?: number | undefined;
  /** The `next` of the previous page, with the same `orderBy`. */
  after?: string | null | undefined;
}

export interface RowPage<Row> {
  rows: Row[];
  /** Where the next page starts; null on the last one. */
  next: string | null;
}

export interface SearchOptions<Row, Rel = unknown, W = With<Rel>> {
  with?: Only<W, Rel> | undefined;
  where?: Where<Row, Rel> | undefined;
  /** Rows given, 1 to 100; default 20. */
  limit?: number | undefined;
  /** False: only the words as written, for a reference or a code. */
  typos?: boolean | undefined;
}

export interface SearchResult<Row> {
  row: Row;
  /** Where the row answers: a few words around the first one found. */
  excerpt: string;
  /** Found only by allowing typing mistakes. */
  approximate: boolean;
}

export interface AggregateOptions<Row, Rel = unknown> {
  /** One result per value of these fields. */
  by?: FieldOf<Row>[];
  count?: true;
  sum?: FieldOf<Row>[];
  avg?: FieldOf<Row>[];
  min?: FieldOf<Row>[];
  max?: FieldOf<Row>[];
  trash?: InTrash | undefined;
  where?: Where<Row, Rel> | undefined;
}

export interface FindOptions<Rel = unknown, W = With<Rel>, X = InTrash> {
  with?: Only<W, Rel> | undefined;
  trash?: X | undefined;
}

/** A field that an admin added to a table with `customFields: true`. */
export interface CustomField {
  /** Never changes, whatever the label becomes: `cf_k3v9x2ab`. */
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  /**
   * What it holds: `date` a day (`2026-12-24`), `choices` several of the `options`, `person` the
   * id of a person, `link` the id of a row of the table `to`, `url` a web address.
   */
  readonly type:
    | "text"
    | "number"
    | "boolean"
    | "date"
    | "choice"
    | "choices"
    | "person"
    | "link"
    | "url";
  readonly options?: string[];
  readonly to?: string;
  /** Filters on it use an index. */
  readonly fast: boolean;
}
export interface CustomFieldInput {
  label: string;
  type: CustomField["type"];
  description?: string | null | undefined;
  /** What a `choice` or `choices` picks from. */
  options?: readonly string[] | undefined;
  /** The table a `link` points at. */
  to?: string | undefined;
  /** Keeps an index, for a field that lists are often filtered on; 20 per table at most. */
  fast?: boolean | undefined;
}
/** A type never changes: define another field, and copy. */
export type CustomFieldChange = Partial<Omit<CustomFieldInput, "type" | "to">>;

/**
 * The custom fields of a table: `await companies.fields.define({ label: "Region", type: "choice",
 * options: ["North", "South"] })`. Their values are in the `custom` of each row. The action that
 * calls this says who may: give it an access level of its own.
 */
export interface CustomFields {
  /** In the order they were added; with `removed`, those that can still come back. */
  list(options?: { removed?: boolean | undefined }): Promise<CustomField[]>;
  /** Adds a field; 100 per table at most. CONFLICT when its label is taken. */
  define(field: CustomFieldInput): Promise<CustomField>;
  /** An option taken off stays on the rows that have it. */
  update(id: string, change: CustomFieldChange): Promise<CustomField>;
  /** Nothing can read or write it any more by a filter; its values go for good 30 days later. */
  remove(id: string): Promise<void>;
  /** Takes back a field removed less than 30 days ago, with its values. */
  restore(id: string): Promise<CustomField>;
}

/** One write that changed a row, as the history of its table keeps it. */
export interface HistoryEntry<Row = any> {
  readonly id: number;
  readonly at: Date;
  /** The person who made it, or the job; null for a write that no action made. */
  readonly by: string | null;
  /** The action, query or job: `deals.move`. */
  readonly action: string | null;
  readonly kind: "insert" | "update" | "delete" | "trash" | "restore";
  /** Each field that changed: `{ stage: ["new", "won"] }`. */
  readonly changes: { readonly [F in keyof Row]?: readonly [Row[F] | null, Row[F] | null] };
}

/** What the person may do with a row that they read, in a table with rights. */
export interface RowRights {
  readonly write: boolean;
  readonly delete: boolean;
  /** The fields that have a right of their own. One that is not read is null in the row. */
  readonly fields: Readonly<Record<string, { readonly read: boolean; readonly write: boolean }>>;
}

/**
 * A table of the app, under its name in the context. In an action, writes are kept and sent as
 * one batch when the action returns (all apply or none); a read after them already sees them,
 * and nobody else does before the end.
 */
export interface TableRepo<Row extends { id: string }, Rel = unknown> {
  /** The fields that admins add, in a table with `customFields: true`. */
  readonly fields: CustomFields;
  /** The row, or NOT_FOUND. */
  get<const W extends With<Rel> = {}, X extends InTrash | undefined = undefined>(
    id: string,
    options?: FindOptions<Rel, W, X>,
  ): Promise<Loaded<Row, Rel, W> & Dates<X>>;
  /** The row, or null. */
  find<const W extends With<Rel> = {}, X extends InTrash | undefined = undefined>(
    id: string,
    options?: FindOptions<Rel, W, X>,
  ): Promise<(Loaded<Row, Rel, W> & Dates<X>) | null>;
  list<const W extends With<Rel> = {}, X extends InTrash | undefined = undefined>(
    options?: ListOptions<Row, Rel, W, X>,
  ): Promise<(Loaded<Row, Rel, W> & Dates<X>)[]>;
  /** The rows one page at a time: no row is seen twice or missed while others are added. */
  page<const W extends With<Rel> = {}, X extends InTrash | undefined = undefined>(
    options?: RowPageOptions<Row, Rel, W, X>,
  ): Promise<RowPage<Loaded<Row, Rel, W> & Dates<X>>>;
  /** Every row, however many: `for await (const deal of deals.each({ where }))`. */
  each<const W extends With<Rel> = {}, X extends InTrash | undefined = undefined>(
    options?: Omit<RowPageOptions<Row, Rel, W, X>, "limit" | "after">,
  ): AsyncIterable<Loaded<Row, Rel, W> & Dates<X>>;
  /**
   * The rows that answer what a person typed, the best first, in the fields the table names in
   * `search`. Accents, capitals and plurals do not count, the last word may be unfinished, words
   * between quotes are searched as they are, and what is typed with a mistake is found after what
   * matches exactly. What an action finds is not checked again when it writes: `get` the row it
   * decides on.
   */
  search<const W extends With<Rel> = {}>(
    text: string,
    options?: SearchOptions<Row, Rel, W>,
  ): Promise<SearchResult<Loaded<Row, Rel, W>>[]>;
  count(where?: Where<Row, Rel>, options?: { trash?: InTrash | undefined }): Promise<number>;
  /**
   * Counts and sums: `aggregate({ by: ["stage"], count: true, sum: ["amount"] })` gives
   * `[{ stage: "new", count: 12, sum: { amount: 48000 } }]`; without `by`, a single result.
   */
  aggregate(options: AggregateOptions<Row, Rel>): Promise<any[]>;
  insert(row: NewRow<Row>): Promise<Row>;
  /** Any number of rows, in a few statements. */
  insertMany(rows: readonly NewRow<Row>[]): Promise<Row[]>;
  /**
   * Replaces the row with the same id; changes nothing when no row has it. Without `custom`, the
   * custom fields stay as they are, here and with `save`.
   */
  update(row: NewRow<Row>): Promise<Row>;
  /** Changes the fields given, and those only; NOT_FOUND when no row has this id. */
  patch(id: string, set: RowChange<Row>): Promise<Row>;
  /** Changes the same fields of every row that matches; how many did. */
  updateMany(options: { where: Where<Row, Rel>; set: RowChange<Row> }): Promise<number>;
  /** Insert or replace; a row in the trash is replaced there, and stays there. */
  save(row: NewRow<Row>): Promise<Row>;
  /**
   * Deletes the row, and those that point at it with `onDelete: "cascade"`; CONFLICT when another
   * row still points at one of them. With a `trash` they go there together, unless `forever`.
   */
  delete(id: string, options?: { forever?: boolean | undefined }): Promise<void>;
  /** Deletes every row that matches; how many did. An empty `where` is refused. */
  deleteMany(options: { where: Where<Row, Rel>; forever?: boolean | undefined }): Promise<number>;
  /**
   * Erases the row for real, with those that point at it with `onDelete: "cascade"`: it leaves the
   * table or its trash, and the history, and a backup put back later does not bring it back. A row
   * deleted before is erased from what is left of it. CONFLICT when another row still points at it.
   */
  erase(id: string): Promise<void>;
  /**
   * Takes a row out of the trash, with what was deleted along with it. NOT_FOUND when it is not
   * there, CONFLICT when what it points at is still there or its unique fields were taken since.
   */
  restore(id: string): Promise<Row>;
  /**
   * What happened to a row, the last write first, in a table with a `history`; 50 entries, or
   * `limit`. `before` an entry's id gives the older ones. A deleted row keeps its history.
   */
  history(
    id: string,
    options?: { limit?: number | undefined; before?: number | undefined },
  ): Promise<HistoryEntry<Row>[]>;
  /**
   * Puts the fields of a row back as they were right after an entry of its history, and brings the
   * row back when it was deleted since. It is a new change, which the history keeps too.
   */
  revert(id: string, options: { to: number }): Promise<Row>;
  /**
   * What the person may do with these rows, by id, for a page that hides a button or says that a
   * field is not theirs to read. A row they do not read is left out. Without `rights` in the
   * table, everything.
   */
  rights(ids: readonly string[]): Promise<Record<string, RowRights>>;
  /** Deletes for good the rows in the trash, all or those that match; how many. */
  emptyTrash(where?: Where<Row, Rel>): Promise<number>;
}

/**
 * Numbers in a row, without a hole: the number is taken with the writes of the action, so an
 * action that fails gives it back. Take the number when the thing becomes final (an invoice that
 * is issued), never for a draft that may be deleted. Actions that take a number of the same
 * series at the same time go one after the other.
 */
export interface Sequences {
  /** The next number, from 1: `await sequences.next("invoice", { per: "2026" })`. */
  next(name: string, options?: { per?: string | number }): Promise<number>;
  /** The last number given, 0 before the first. */
  last(name: string, options?: { per?: string | number }): Promise<number>;
  /** Says that numbers up to `n` are taken, by another tool for instance. Never goes back. */
  skipTo(name: string, n: number, options?: { per?: string | number }): Promise<void>;
}

export interface Events {
  /** Emits an event the definition declares in `emits`; handlers run as their `mode` says. */
  emit(name: string, payload: unknown): void;
}

export interface Timers {
  /** Arms a timer on a declared schedule; `key` keeps one timer per key (a second call moves it). */
  set(
    schedule: { readonly name: string },
    at: Date,
    input: unknown,
    options?: { key?: string },
  ): Promise<{ id: string; replaced: boolean }>;
  cancel(
    schedule: { readonly name: string },
    by: { id: string } | { key: string },
  ): Promise<boolean>;
}

export interface Secrets {
  /**
   * A secret the app declares in app.ts: one of `secrets` (`INSEE_API_KEY`), set by an admin in
   * Administration, or one of `personSecrets`, the value the person of the request gave in their
   * account. Kept sealed in the Vault; refused with UNAVAILABLE while it has no value.
   */
  get(name: string): Promise<string>;
}

export interface Settings {
  /**
   * The value of a `setting()` for whoever calls: the closest one given to them, or the default
   * of the code. It does not change during a request. A job, which has no person, reads the value
   * of everyone; a workflow that must keep one for days reads it in a step.
   */
  get<S extends z.ZodType>(setting: SettingDefinition<S>): z.output<S>;
}

export interface Flags {
  /** Whether a `flag()` is on for whoever calls. It does not change during a request. */
  on(flag: FlagDefinition): boolean;
}

export interface Http {
  /**
   * fetch, limited to the hosts app.ts lists under `network.fetch` (`api.stripe.com`,
   * `*.stripe.com`): https only, 8 MiB of body each way, 30 seconds. The host makes the call and
   * audits the name it reached. It is the only way out: the global `fetch` reaches nothing on
   * Forgeron Cloud. A host that cannot be reached is UNAVAILABLE, one not listed FORBIDDEN.
   */
  fetch(url: string | URL, init?: RequestInit): Promise<Response>;
}

/** One connector of app.ts: an API reached with an account the app never sees. */
export interface Connector {
  /**
   * fetch, from the address the connector leads to: `fetch("/orders?status=open")`. Also takes a
   * whole address under it, as an API gives for its next page. The host adds what proves who
   * calls, in the place of anything the app would write there. `json`: a body, sent as JSON.
   * For Google and Microsoft, also a whole address of theirs. NOT_CONNECTED until an admin said
   * where it leads, or until the person connected their account (`delegated`). A redirect to
   * another place comes back as it is.
   */
  fetch(path: string, init?: ConnectorInit): Promise<Response>;
  status(): Promise<ConnectorStatus>;
}

/** What a statement of a database takes: a list is an array of PostgreSQL, an object is JSON. */
export type SqlInput =
  | null
  | boolean
  | number
  | string
  | bigint
  | Date
  | Uint8Array
  | readonly unknown[]
  | { readonly [key: string]: unknown };

/**
 * One connector of app.ts to a database the Organization already has. Statements only read,
 * unless app.ts says `write: true`. Its values always go apart: `$1` for PostgreSQL, `?` for
 * MySQL.
 */
export interface SqlConnector {
  /**
   * The rows of a statement: `query<Order>("select * from orders where id = $1", [id])`. Whole
   * numbers past 2^53 and decimals are strings, an instant is ISO 8601, bytes are a Uint8Array.
   * More than 10 000 rows or 8 MiB is an error, never a part of the answer.
   */
  query<Row = Record<string, unknown>>(sql: string, params?: readonly SqlInput[]): Promise<Row[]>;
  /** Runs a statement for what it changes: how many rows, and the id MySQL gave the first one. */
  execute(sql: string, params?: readonly SqlInput[]): Promise<SqlExecution>;
  status(): Promise<ConnectorStatus>;
}

export interface SqlExecution {
  affected: number;
  insertId: number | string | null;
}

export interface ConnectorStatus {
  connected: boolean;
  /** The address of the account, when its service tells it. */
  account: string | null;
  /**
   * For an account of each person's own: the link where they connect it, or another one. Add
   * `?return=/deals` for the page they come back to. Null for what an admin connects.
   */
  connectUrl: string | null;
}

export type ConnectorInit = Omit<RequestInit, "redirect"> & { json?: unknown };

export interface Kv {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { ttlSeconds?: number }): Promise<void>;
  delete(key: string): Promise<boolean>;
  list(prefix?: string): Promise<string[]>;
}

/** The app's realtime channels (`realtime` in app.ts). */
export interface Realtime {
  /**
   * Tells everyone who joined `channel` (or one instance of it, `key`) that something happened.
   * From an action it leaves once the action's writes are saved: a page that reads again sees
   * them. `data` is a small notice (32 KB of JSON at most), not the data itself.
   */
  publish(
    channel: string,
    event: string,
    data?: unknown,
    options?: { key?: string },
  ): Promise<void>;
}

/** A file the app keeps. */
export interface FileInfo {
  key: string;
  /** Its size, in bytes. */
  size: number;
  /** Changes with the bytes: the same etag is the same file. */
  etag: string;
  contentType: string | null;
  uploadedAt: Date;
  metadata: Record<string, string>;
}

/** A part of a file: `length` bytes from `offset`, to the end without a `length`. */
export interface FileRange {
  offset?: number;
  length?: number;
}

/** What {@link Files.upload} opens. Give it to the page as it is: it is plain JSON. */
export interface FileUpload {
  id: string;
  key: string;
  /** Where the browser sends the parts (`uploadFile`): it needs no session, so keep it private. */
  url: string;
  size: number;
  partSize: number;
  parts: number;
  /** The parts that arrived, by number, from 1. */
  received: number[];
  complete: boolean;
  /** The upload goes by itself after this time (RFC 3339). */
  expiresAt: string;
}

interface FileWriteOptions {
  contentType?: string;
  metadata?: Record<string, string>;
  /** `false` refuses with PRECONDITION_FAILED when the key already holds a file. */
  overwrite?: boolean;
}

/**
 * The files of the app, of any size, under the size and types `resources.blob` declares in
 * app.ts. A key is a path (`invoices/2026/001.pdf`).
 */
export interface Files {
  /** What is known of a file, without its bytes. */
  head(key: string): Promise<FileInfo | null>;
  /** The bytes, in memory: read a big file with `stream`, or a `range` of it. */
  get(key: string, options?: { range?: FileRange }): Promise<Uint8Array | null>;
  /** The bytes as they are read, for a file too big for memory. */
  stream(key: string, options?: { range?: FileRange }): Promise<ReadableStream<Uint8Array> | null>;
  /** Writes a file, whatever its size: a big one, or a stream, is sent in parts. */
  put(
    key: string,
    body: Uint8Array | string | Blob | ReadableStream<Uint8Array>,
    options?: FileWriteOptions,
  ): Promise<FileInfo>;
  delete(key: string): Promise<boolean>;
  /** The keys of every file under `prefix`. */
  list(prefix?: string): Promise<string[]>;
  /**
   * One page of files (1,000 at most). With `delimiter: "/"`, the files of one folder, and the
   * folders in it. `cursor` asks for the next page; null when there is none.
   */
  browse(options?: {
    prefix?: string;
    delimiter?: string;
    cursor?: string | null;
    limit?: number;
  }): Promise<{ files: FileInfo[]; folders: string[]; cursor: string | null }>;
  /**
   * A short-lived address to download (`GET`) or upload (`PUT`) a file straight from the browser,
   * without the bytes passing through the app. A download takes ranges (a video plays, a cut
   * download goes on), and `filename` saves it under that name. For an upload of more than a few
   * megabytes, prefer `upload`, which goes on after a cut.
   */
  url(
    key: string,
    options?: {
      method?: "GET" | "PUT";
      expiresSeconds?: number;
      contentType?: string;
      filename?: string;
    },
  ): Promise<{ url: string; method: "GET" | "PUT"; expiresAt: string }>;
  /**
   * Opens an upload for a browser, for a file of any size. The page sends the file with
   * `uploadFile(upload, file)` of `@stackforge/sdk/pages`; it shows here once it is whole.
   * Open for a day unless `expiresSeconds` says otherwise (a week at most).
   */
  upload(
    key: string,
    options: FileWriteOptions & { size: number; expiresSeconds?: number },
  ): Promise<FileUpload>;
  /** Where an upload stands; null when it is given up or expired. */
  uploadStatus(id: string): Promise<FileUpload | null>;
  /** Gives up an upload and its parts. */
  cancelUpload(id: string): Promise<boolean>;
}

/** What {@link Images.resize} is asked. */
export interface ResizeOptions {
  /** The key the smaller picture is kept under: a file there is replaced. */
  save: string;
  /** In pixels, 4096 at most. With one of the two, the other follows. */
  width?: number;
  height?: number;
  /**
   * With both: `inside` (the default) keeps the whole picture within them, `cover` fills them and
   * cuts what goes past, on both sides alike.
   */
  fit?: "inside" | "cover";
  /** Without it, a PNG when the picture lets something show through, a JPEG otherwise. */
  format?: "jpeg" | "png" | "webp";
  /** Of a JPEG, from 1 to 100: 80 without it. */
  quality?: number;
  metadata?: Record<string, string>;
}

/** A picture the app keeps, with its size in pixels. */
export interface ImageInfo extends FileInfo {
  width: number;
  height: number;
}

/** The pictures among the files of the app: JPEG, PNG and WebP. */
export interface Images {
  /**
   * Makes the picture `key` smaller and keeps it under `save`; its bytes never pass through the
   * app. It is never made larger than it is. A photo is turned the way it was held, and what the
   * phone wrote in it (where, when, with what) is left out. A file that is not a picture is a
   * CONFLICT, one with too many pixels TOO_LARGE.
   */
  resize(key: string, options: ResizeOptions): Promise<ImageInfo>;
}

/** What {@link Documents.pdf} is asked. */
export interface PdfOptions {
  /** The key the PDF is kept under: a file there is replaced. */
  save: string;
  /** `A4` without it. */
  size?: "A3" | "A4" | "A5" | "Letter";
  landscape?: boolean;
  /** In millimetres, on the four sides: 15 without it, 100 at most. */
  margin?: number;
  /** Repeated on every page, in the margin: `<PageNumber />` and `<TotalPages />` go here. */
  header?: ReactNode;
  footer?: ReactNode;
  /** What a reader shows as the name of the document. */
  title?: string;
  author?: string;
  /** Of the text, for a screen reader: `fr`, `en-GB`. */
  language?: string;
  /** Fonts of the app's files (TTF, OTF, WOFF2), by key, before Forgeron Text. */
  fonts?: string[];
  /** Writes a PDF/A-3a, made to be kept for years; it needs a `language`. */
  archive?: boolean;
  /** Text files inside the PDF, as electronic invoices have. */
  attachments?: PdfAttachment[];
  metadata?: Record<string, string>;
}

export interface PdfAttachment {
  filename: string;
  content: string;
  contentType: string;
  description?: string;
  /** What it is to the pages: `alternative` for the XML of an invoice, `supplement` without it. */
  relationship?: "source" | "data" | "alternative" | "supplement";
}

/** Documents made of components, as pages are. */
export interface Documents {
  /**
   * Writes a PDF and keeps it under `save`. The components give HTML with inline styles or a
   * `<style>`; they may be async, but have no hooks. The `src` of an `<img>` is the key of a file
   * of the app: a document reaches no address. What a PDF cannot hold is a CONFLICT that says why.
   */
  pdf(document: ReactNode, options: PdfOptions): Promise<FileInfo>;
}

export interface Audit {
  /**
   * A business event worth keeping (who approved a discount): kept in the audit log of the app
   * with the person and the request, once the writes of the action are done. The name holds at
   * most 100 characters, the details 8 KB as JSON.
   */
  record(event: string, details?: Record<string, unknown>): void;
}

/** An address (`"a@b.fr"`, `{ email, name }`), or a person of the Organization by id. */
export type MailAddress = string | { email: string; name?: string } | { person: string };

export interface MailAttachment {
  filename: string;
  /** Bytes, or text sent as UTF-8. */
  content: Uint8Array | string;
  contentType: string;
  /** Shows the file inside the HTML (`<img src="cid:logo">`) instead of attaching it. */
  inlineId?: string;
}

export interface Mail {
  to: MailAddress | readonly MailAddress[];
  cc?: MailAddress | readonly MailAddress[];
  bcc?: MailAddress | readonly MailAddress[];
  replyTo?: string | { email: string; name?: string };
  /** The name shown beside the Organization's address; the app's name when absent. */
  fromName?: string;
  subject: string;
  /** At least one of text and html. */
  text?: string;
  html?: string;
  attachments?: readonly MailAttachment[];
  /** A short label for the reports (`invitation`): never a person's data. */
  tag?: string;
  /**
   * What the mail is about, in the app's own words: the id of an invoice, of a ticket. In an app
   * that receives mail, the answer comes back with it (`mail.thread` of `on.mail`).
   */
  thread?: string;
  /** Sends from an address the app receives mail at (`on.mail`): `billing`. */
  from?: string;
  /** Two sends with the same key within 24 hours send one mail (a retried job). */
  idempotencyKey?: string;
}

/**
 * What became of a mail. `sent`: the provider took it. `delivered`: the recipient's server did.
 * `delayed`: it is tried again. `bounced`: refused for good. `complained`: reported as spam.
 * `blocked`: not sent, the Organization no longer writes to that address. `captured`: kept by a
 * development host, which sends nothing.
 */
export type SentMailStatus =
  | "queued"
  | "captured"
  | "sent"
  | "delivered"
  | "delayed"
  | "bounced"
  | "complained"
  | "blocked"
  | "failed";

export interface SentMail {
  id: string;
  at: Date;
  subject: string;
  tag?: string;
  thread?: string;
  /** Of all the recipients, the status that asks for the most attention. */
  status: SentMailStatus;
  /** Each with an address, or the id of the person the mail named: never a member's address. */
  recipients: {
    email?: string;
    person?: string;
    status: SentMailStatus;
    at: Date;
    /** What the recipient's server or the provider said. */
    reason?: string;
  }[];
}

/** A mail received at an address of the app. */
export interface ReceivedMail {
  /** The same when the same mail comes twice. */
  id: string;
  receivedAt: string;
  /** The address of the trigger: `support`. */
  address: string;
  /** What followed `+` in the address. */
  tag?: string;
  /** What the app said the mail answered is about (`thread` of `email.send`, `email.address`). */
  thread?: string;
  from: { email: string; name?: string };
  /** The sender's domain proved it sent this mail (DMARC). Without it, `from` proves nothing. */
  verified: boolean;
  /** The member of the Organization who wrote it, only when `verified`. */
  person?: string;
  auth: { spf: string; dkim: string; dmarc: string };
  to: { email: string; name?: string }[];
  cc: { email: string; name?: string }[];
  replyTo?: { email: string; name?: string };
  subject: string;
  /** All the text. */
  text: string;
  /** The text without the conversation quoted under it. */
  reply: string;
  /** Without script, form, style, nor anything loaded from elsewhere. */
  html?: string;
  attachments: {
    filename: string;
    contentType: string;
    size: number;
    /** The file, for `ctx.files.get`; null when `resources.blob` of the app takes no such file. */
    key: string | null;
    /** An image shown inside the HTML, by the name `cid:` gives it there. */
    inlineId?: string;
  }[];
  messageId?: string;
  /** By lowercase name. */
  headers: Record<string, string>;
}

/** An answer to a mail received: `to` its sender, unless told otherwise, `subject` as theirs. */
export type MailReply = Omit<Mail, "to" | "subject" | "from"> &
  Partial<Pick<Mail, "to" | "subject">>;

export interface Email {
  /**
   * Sends a mail from the Organization's address; needs `email.send` in app.ts. It leaves once
   * the code's writes are saved: when the action or the job fails, nothing is sent. A query
   * cannot send. In dev the mail is kept, not sent: `stackforge dev` shows it, testApp has it
   * in `outbox.email`. The id can be saved in the same action: `get` follows the mail with it.
   */
  send(mail: Mail): Promise<{ id: string }>;
  /**
   * Answers a mail of `on.mail`, in the same conversation and from the address it was written to.
   * An answer the app gives by itself says so to the other server, and one address gets 20 a day
   * at most: two robots never write to each other for ever.
   */
  reply(
    mail: Pick<ReceivedMail, "id" | "address" | "from" | "replyTo" | "subject" | "thread">,
    answer: MailReply,
  ): Promise<{ id: string }>;
  /**
   * An address of its own for a subject of the app, a project or a client: what is written to it
   * reaches the trigger of `to` with this `thread`. The same two give the same address. Nobody
   * can guess it, and whoever has it may write. Needs `email.receive`.
   */
  address(at: { to: string; thread: string }): Promise<string>;
  /** What became of a mail of the last 30 days; null when it has not left yet or is unknown. */
  get(id: string): Promise<SentMail | null>;
}

export interface Sms {
  /**
   * A number as it is dialled from any country (`+33612345678`), or `{ person }` for a member:
   * it goes to the number they gave and proved, which the app never sees.
   */
  to: string | { person: string };
  /** A message of 160 characters, or 70 with a letter or a sign outside the GSM alphabet; longer, it is billed as several. */
  text: string;
  /** What it is about (`site.down`), for the admins: never a person's data. */
  tag?: string;
}

/** What became of a text message. */
export interface SentSms {
  id: string;
  at: Date;
  /** `sent`: the provider took it; some never say more. */
  status: "queued" | "sent" | "delivered" | "failed";
  tag?: string;
  /** Why it failed: `not_connected`, `country_closed`, `over_limit`, or the provider's own code. */
  reason?: string;
}

/**
 * Text messages, through the account an admin connected at a provider (`stackforge sms connect`).
 * For what a person needs to know now, never to sell: such a message must say how to stop it.
 */
export interface SmsClient {
  /**
   * Sends a text message; needs `sms.send` in app.ts. It leaves once the code's writes are saved.
   * In dev it is kept, not sent: testApp has it in `outbox.sms`.
   */
  send(sms: Sms): Promise<{ id: string }>;
  /** What became of one of the last 30 days; null when it has not left yet or is unknown. */
  get(id: string): Promise<SentSms | null>;
}

/** The operations of other apps this app consumes; needs `bridges.consume` in app.ts. */
export interface Bridges {
  /**
   * Calls an operation another app publishes, declared with `consume()` in bridges/: the
   * provider runs it with the person's own access there. From a job, a trigger or a workflow, the
   * app calls by itself: only an operation both apps declare `unattended`. Throws UNAVAILABLE when the provider
   * is not installed, PRECONDITION_FAILED when its contract changed, and the provider's own
   * error otherwise. It runs at once: an action that fails afterwards does not undo it.
   */
  call<I, O>(
    consumed: { readonly __consumed?: [I, O]; readonly name: string },
    input: I,
  ): Promise<O>;
}

/** A piece of a question: words, a file of the app by its key, or the bytes of one. */
export type AiContent =
  | string
  | { file: string; contentType?: string }
  | { data: Uint8Array; contentType: string; name?: string };

export interface AiCallOptions {
  /** A name of the Organization, never a provider's: `fast`, `smart`, or one an admin gave. */
  model: string;
  /** The most tokens it may answer, 16,000 unless given. */
  maxOutput?: number;
  /** How much the model thinks first; its own habit unless given. */
  effort?: "low" | "medium" | "high";
  /** The same key gives the same answer for 24 hours, paid once: a retried job asks safely. */
  key?: string;
}

export interface AiAsk extends AiCallOptions {
  system?: string;
  /** What was said before: `reply.message` of each answer, and the person's own messages. */
  messages?: readonly (AiMessage | { role: "system" | "user" | "assistant"; content: string })[];
  /** The question, after `messages`. */
  prompt?: string | readonly AiContent[];
}

export interface AiUsage {
  /** Tokens read, those of the provider's cache (`cached`, `written`) included. */
  input: number;
  output: number;
  cached: number;
  written: number;
  /** In millionths of a US dollar; null when the price of the model is not known. */
  costMicros: number | null;
}

export interface AiReply {
  text: string;
  /** The answer stopped at `maxOutput`. */
  cut: boolean;
  /** The answer, to give back in `messages` to go on. */
  message: Extract<AiMessage, { role: "assistant" }>;
  /** The provider's own name of the model that answered. */
  model: string;
  usage: AiUsage;
}

/** An answer as it comes: iterate it for its words, or wait for `reply()`. It is read once. */
export interface AiStream extends AsyncIterable<string> {
  /** The words, and what the model thinks when its provider tells it. */
  events(): AsyncIterable<AiEvent>;
  /** The whole answer, once it is read; reads it when nobody did. */
  reply(): Promise<AiReply>;
}

/**
 * The models of the Organization; needs `ai.tokens` in app.ts. The host keeps the keys, holds
 * the budgets and audits each call with its cost. In dev without a key, the answers are
 * simulated; in a test, `script()` gives them. A call throws RATE_LIMITED when a budget is spent,
 * FORBIDDEN for a model the Organization does not offer, UNAVAILABLE while it has none or when
 * the provider does not answer, PRECONDITION_FAILED when the model declines.
 */
export interface Ai {
  text(ask: AiAsk): Promise<AiReply>;
  /** An answer of the shape of `output`, checked; a wrong one is asked again once. */
  object<S extends z.ZodType>(
    ask: AiAsk & { output: S },
  ): Promise<Omit<AiReply, "text" | "cut"> & { value: z.output<S> }>;
  stream(ask: AiAsk): AiStream;
  /** One call as host-api/1 has it, tools included: for a framework of your own. */
  generate(args: OpArgs<"ai.generate">): Promise<OpResult<"ai.generate">>;
  /** The models this app may ask for. */
  models(): Promise<OpResult<"ai.models">["models"]>;
}

/**
 * Sends a message to a person, or posts its `chat` text in a channel: `{ channel: "sales" }` is
 * a name of the app's own, which an admin connects to a channel of Slack or Teams.
 */
export type Notify = <P>(
  to: string | { channel: string },
  message: { readonly name: string; readonly __payload?: P },
  payload: P,
) => Promise<void>;

/** Somebody who is no member, and signs in to this app alone. */
export interface Guest {
  id: string;
  email: string;
  createdAt: Date;
  /** The day of their last visit, or when they were invited. */
  seenAt: Date;
}

export interface GuestExport {
  guest: Guest;
  /** By table. */
  rows: Record<string, Record<string, unknown>[]>;
}

export interface GuestBook {
  /**
   * Makes a guest out of an address and mails it the way to `path` of the public address, `/`
   * without it, at once. The same address gives the same guest, and the mail again: 5 an hour at
   * most. Keep the id in your rows (`outside: { guests: { own } }`) to show them to this guest.
   */
  invite(to: { email: string; path?: string }): Promise<{ id: string }>;
  /** Null when there is no such guest, or they were removed. */
  get(id: string): Promise<Guest | null>;
  /** The guests by id, 50 without `limit` (100 at most); `after`: the id of the last one read. */
  list(options?: { after?: string; limit?: number }): Promise<Guest[]>;
  /**
   * What the app holds about them, for whoever asks for a copy: who they are, and their rows of
   * each table that says whose they are (`outside: { guests: { own } }`), the trash included.
   */
  export(id: string): Promise<GuestExport | null>;
  /**
   * Erases them: signed out and unknown once the action is saved, with their rows, what goes with
   * these, and their history. Says whether there was one. What the app keeps elsewhere, as files,
   * is its own to delete. The host does the same for those who did not come for as long as `keep`
   * of `guests` says, each night.
   */
  remove(id: string): Promise<boolean>;
  /**
   * An address that opens one page for whoever holds it, without an account: a quote to read, a
   * form to fill in. `to` is a page with `audience: "public"`, as declared (`/quotes/:id`), and
   * `for` is in `days`, 366 at most. The page and its actions ask `ctx.caller.link(to)` what it
   * opens. Give it as it is, and keep the id to end it: the address is not shown again.
   */
  link(link: {
    to: string;
    params?: Record<string, string>;
    for: `${number} days`;
  }): Promise<{ id: string; url: string }>;
  /** Ends a link at once. Says whether there was one. */
  unlink(id: string): Promise<boolean>;
}

/** Where the app runs: one of its Organization's instances. */
export interface Instance {
  /** Its name, as `stackforge instance list` shows it: `main`, or `lyon`. */
  readonly name: string;
  /** The Organization's main instance; always true with one, and on this computer. */
  readonly main: boolean;
}

/** The app itself, as its people reach it. */
export interface AppAddress {
  /**
   * The full address of a page of the app, for a mail or another tool: `app.url("/orders/12")`.
   * It follows the app to its Organization's own domain, so never write an address by hand.
   */
  url(path?: string): string;
}

/** What `workflows` needs of a `workflow()`. */
interface WorkflowOf<I extends z.ZodType, O extends z.ZodType | undefined> {
  readonly name: string;
  readonly options: { readonly input: I; readonly output?: O };
}

export interface RunState<T = unknown> {
  id: string;
  /**
   * `ready`: about to go on, or to be tried again. `waiting`: stopped in a sleep or a wait.
   */
  state: "ready" | "running" | "waiting" | "done" | "failed" | "cancelled";
  /** What it gave back, once it is done. */
  output: T | null;
  /** Why it failed, the last time. */
  error: string | null;
}

/** The workflows of the app, from an action, a job, a handler or a step. */
export interface Workflows {
  /**
   * Starts one with the writes of this code: when they are not saved, nothing starts. With a
   * `key`, one run per key: a second start gives the first one back (`started: false`), while it
   * goes on and for a week after. With an `order`, the runs of the same order go one by one.
   */
  start<I extends z.ZodType>(
    workflow: WorkflowOf<I, any>,
    input: z.input<I>,
    options?: { key?: string; order?: string; at?: Date },
  ): Promise<{ id: string; started: boolean }>;
  /** Where one is; `null` when there is none, or it ended long ago (a week, a month if it failed). */
  get<O extends z.ZodType | undefined>(
    workflow: WorkflowOf<any, O>,
    by: { id: string } | { key: string },
  ): Promise<RunState<O extends z.ZodType ? z.output<O> : unknown> | null>;
  /** Stops one for good, with the writes of this code; says whether it was still going on. */
  cancel(
    workflow: { readonly name: string },
    by: { id: string } | { key: string },
  ): Promise<boolean>;
}

export interface ApprovalAnswer {
  person: string;
  approved: boolean;
  comment: string | null;
  at: Date;
  /** Given with the person's passkey. */
  signed: boolean;
}

/** What a workflow asks with `step.approval`, as those who may answer see it. */
export interface PendingApproval {
  run: string;
  step: string;
  /** The workflow that asks. */
  workflow: string;
  title: string;
  show: Record<string, unknown>;
  /** Where they see what it is about: a path of the app. */
  link: string | null;
  /** Who started the workflow; null when nobody did. */
  askedBy: string | null;
  askedAt: Date;
  /** After it, it is too late to answer. */
  until: Date | null;
  need: number;
  answers: ApprovalAnswer[];
  /** Where the person reads it and says yes with their passkey, when it has to be signed. */
  signAt: string | null;
}

/** The approvals of the app, for the person who acts: a job has none. */
export interface Approvals {
  /** Those that wait for this person, the oldest first. */
  list(): Promise<PendingApproval[]>;
  /**
   * This person's answer, given at once and once. Throws FORBIDDEN when they are not asked or
   * started it themselves, PRECONDITION_FAILED when it is over, they already answered, or a yes
   * has to be signed: send them to `signAt`.
   */
  answer(
    approval: { readonly run: string; readonly step: string },
    answer: { approved: boolean; comment?: string },
  ): Promise<{ status: "open" | "approved" | "declined"; missing: number }>;
}

type AnyRow = z.ZodType<{ id: string }>;

/** The fields of a row that are sealed. */
type SealedKey<Row> = {
  [K in keyof Row]-?: NonNullable<Row[K]> extends Sealed ? K : never;
}[keyof Row] &
  string;
type OpenOf<V> = NonNullable<V> extends Sealed<infer T> ? T : never;

/** The Enclave fields of the app (`sealed()`, and `data` in app.ts). */
export interface EnclaveClient {
  /**
   * Closes values, to write in a row of `table`: `ctx.employees.insert({ name, ...(await
   * ctx.enclave.seal(employees, { iban })) })`.
   */
  seal<
    S extends AnyRow,
    V extends { [K in SealedKey<z.output<S>>]?: OpenOf<z.output<S>[K]> | null },
  >(
    table: { readonly name: string; readonly row: S },
    values: V,
  ): Promise<{
    [K in keyof V & SealedKey<z.output<S>>]: null extends V[K]
      ? z.output<S>[K]
      : NonNullable<z.output<S>[K]>;
  }>;
  /**
   * Opens fields of one row, for the person who acts: `ctx.enclave.open(employees, id, ["iban"], {
   * why: "Pays the salary of June" })`. Throws NOT_FOUND when they see no such row. The audit log keeps who
   * opened what, of which row and why. The same call can then send nothing outside the
   * Organization: no mail, no message, no request.
   */
  open<S extends AnyRow, K extends SealedKey<z.output<S>>>(
    table: { readonly name: string; readonly row: S },
    id: string,
    fields: readonly K[],
    options: { why: string },
  ): Promise<{ [F in K]: OpenOf<z.output<S>[F]> | null }>;
}

/** The built-ins of the context. */
export interface BaseContext {
  readonly clock: Clock;
  readonly ids: Ids;
  readonly logger: Logger;
  readonly telemetry: AppTelemetry;
  readonly audit: Audit;
  readonly person: Person;
  readonly caller: CallerInfo;
  /** The context of the app itself, for an `audience` that is not the members: see `asApp`. */
  readonly asApp: Context;
  /** The instance this runs in: an app can say that it is not the main one. */
  readonly instance: Instance;
  /** The app's own address, whoever asks and in a job too: `app.url("/orders/12")`. */
  readonly app: AppAddress;
  readonly requestId: string;
  /** Throws FORBIDDEN unless the policy rule (`"deal.move"`) allows `subject` for this person. */
  authorize(rule: string, subject?: unknown): void;
  /** Kysely on the app's database; in an action its writes join the batch. */
  readonly db: Kysely<any>;
  readonly sequences: Sequences;
  readonly events: Events;
  readonly notify: Notify;
  readonly email: Email;
  /** The guests of the app; needs `guests` and the permission `guests.sign-in` in app.ts. */
  readonly guests: GuestBook;
  readonly sms: SmsClient;
  /** The fields closed by the host; needs `data` in app.ts. */
  readonly enclave: EnclaveClient;
  readonly bridges: Bridges;
  readonly directory: Directory;
  readonly admin: Administration;
  readonly timers: Timers;
  readonly workflows: Workflows;
  readonly approvals: Approvals;
  readonly secrets: Secrets;
  readonly settings: Settings;
  readonly flags: Flags;
  readonly http: Http;
  /** The connectors of app.ts, by name: `ctx.connectors.erp.fetch("/orders")`. */
  readonly connectors: Readonly<AppConnectors & Record<string, Connector & SqlConnector>>;
  readonly kv: Kv;
  readonly files: Files;
  readonly images: Images;
  readonly documents: Documents;
  readonly ai: Ai;
  readonly realtime: Realtime;
  /** The public API of the modules this one `uses`, by module name. */
  readonly modules: Readonly<Record<string, any>>;
}

/** Tables and services of the app join the built-ins under their own names. */
export type Context = BaseContext & {
  readonly [T in keyof AppTables]: TableRepo<RowIn<T>, RelIn<T>>;
} & { readonly [name: string]: any };

/** What a job receives as its first argument. */
export interface JobRun {
  /** Stable across the retries of one firing: the key of its steps. */
  readonly runId: string;
  readonly scheduledAt: Date;
  /**
   * A durable step: on a retry, a step that already finished returns its saved result instead
   * of running again. The id is a literal, or a literal prefix and an object id (`remind-${id}`).
   */
  step<T>(id: string, run: () => Promise<T> | T): Promise<T>;
}
