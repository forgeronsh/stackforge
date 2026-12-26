/**
 * What an Organization gives to the settings and flags of its apps, kept in its directory beside
 * who gets which app: going back to an older version of an app changes none of it. A value is
 * never converted nor erased when the app changes; the SDK passes over what a version refuses.
 *
 * `crates/sf-members/src/settings.rs` is the same in Rust; `fixtures/settings/changes.json` holds
 * both to the same answers.
 */
import type { GivenSetting, OpResult, SetValue } from "@stackforge/contracts/host-api";
import type { FlagDeclaration, SettingDeclaration } from "@stackforge/contracts/manifest";
import type { SettingChange } from "@stackforge/contracts/settings";

import { z } from "zod";

import { byteLength } from "./bytes.ts";
import type { SqlDriver, SqlParam } from "./driver.ts";

/** The settings and flags the live version of an app declares, by name. */
export interface DeclaredSettings {
  /** `schema` is the JSON Schema itself, not its name in the manifest. */
  settings: Record<string, Omit<SettingDeclaration, "schema"> & { schema: unknown }>;
  flags: Record<string, FlagDeclaration>;
}

const objectOr = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** Those of a manifest, each setting with its schema in place of its name. */
export function declaredSettings(manifest: Record<string, unknown>): DeclaredSettings {
  const schemas = objectOr(manifest.schemas);
  return {
    settings: Object.fromEntries(
      Object.entries(objectOr(manifest.settings)).map(([name, value]) => {
        const setting = value as SettingDeclaration;
        return [name, { ...setting, schema: schemas[setting.schema] ?? {} }];
      }),
    ),
    flags: objectOr(manifest.flags) as DeclaredSettings["flags"],
  };
}

/** What a caller did wrong, in a sentence they can read. */
export class SettingRefused extends Error {}

/**
 * What was given to the settings and flags of an app for one person: their own values, those of
 * their teams and those of everyone, in the order they are kept. Which one counts is the SDK's to
 * say. `person` null: a job, a machine or a visitor. The Rust host does the same (`sf-host`).
 */
export function givenTo(
  all: readonly GivenSetting[],
  person: { id: string; teams: readonly string[] } | null,
): GivenSetting[] {
  return all.filter(({ to }) => {
    if (to === "everyone") return true;
    if (person === null) return false;
    const [kind, id] = split(to);
    return kind === "team" ? person.teams.includes(id) : id === person.id;
  });
}

const split = (to: string) =>
  [to.slice(0, to.indexOf(":")), to.slice(to.indexOf(":") + 1)] as const;

/** The most a value takes, in bytes of JSON: more is data of the app. */
const VALUE_BYTES = 2048;

/** `position` is the order of the teams, from 1; 0 for everyone and for a person. */
export const SETTING_SCHEMA = `CREATE TABLE IF NOT EXISTS app_setting (app TEXT NOT NULL,
  name TEXT NOT NULL, subject TEXT NOT NULL, value TEXT NOT NULL, position INTEGER NOT NULL,
  percent INTEGER, locked INTEGER NOT NULL DEFAULT 0, updated INTEGER NOT NULL,
  updated_by TEXT NOT NULL, PRIMARY KEY (app, name, subject))`;

interface Row extends SetValue {
  name: string;
}

export class SettingStore {
  readonly #sql: SqlDriver;

  /** The table is there already ({@link SETTING_SCHEMA}). */
  constructor(sql: SqlDriver) {
    this.#sql = sql;
  }

  #rows(app: string): Row[] {
    return this.#sql
      .exec(
        `SELECT name, subject, value, percent, locked, updated, updated_by FROM app_setting
         WHERE app = ? ORDER BY name, position, subject`,
        [app],
      )
      .rows.map(([name, to, value, percent, locked, updated, by]) => ({
        name: String(name),
        to: String(to),
        value: JSON.parse(String(value)) as SetValue["value"],
        ...(percent === null ? {} : { percent: Number(percent) }),
        ...(Number(locked) === 1 ? { locked: true } : {}),
        updated_at: new Date(Number(updated) * 1000).toISOString(),
        updated_by: String(by),
      }));
  }

  /** Everything given to an app, for its host. */
  given(app: string): GivenSetting[] {
    return this.#rows(app).map(({ updated_at: _at, updated_by: _by, ...given }) => given);
  }

  /** What was given under a name, or else under the one it had before. */
  #values(app: string): (name: string, was?: string) => SetValue[] {
    const rows = this.#rows(app);
    const under = (name: string) =>
      rows.filter((r) => r.name === name).map(({ name: _name, ...value }) => value);
    return (name, was) => {
      const own = under(name);
      return own.length === 0 && was !== undefined ? under(was) : own;
    };
  }

  /**
   * What an admin gave that counts in the version `from` and would not in `next`: they decide
   * before it installs. A flag is not here: it is meant to go.
   */
  lost(app: string, from: DeclaredSettings, next: DeclaredSettings): string[] {
    const values = this.#values(app);
    return Object.entries(from.settings).flatMap(([name, old]) => {
      const judgeOld = judgeOf(old.schema);
      const given = values(name, old.was).filter((v) => judgeOld(v.value) === null);
      const now =
        next.settings[name] ?? Object.values(next.settings).find(({ was }) => was === name);
      if (given.length === 0) return [];
      if (now === undefined)
        return [`setting ${name}: it is gone, and what was given to it no longer counts`];
      const judge = judgeOf(now.schema);
      return given
        .filter((v) => judge(v.value) !== null)
        .map((v) => {
          const text = JSON.stringify(v.value);
          const value = byteLength(text) > 60 ? "the value" : text;
          return `setting ${name}: ${value} given to ${v.to} is no longer accepted`;
        });
    });
  }

  /** What the app declares, with what was given to each: `admin.settings.list`. */
  view(app: string, { settings, flags }: DeclaredSettings): OpResult<"admin.settings.list"> {
    const values = this.#values(app);
    const judged = (all: SetValue[], schema: unknown) => {
      const judge = judgeOf(schema);
      return all.map((v) => {
        const problem = judge(v.value);
        return problem === null ? v : { ...v, problem };
      });
    };
    return {
      settings: Object.entries(settings).map(([name, s]) => ({
        name,
        label: s.label,
        description: s.description ?? null,
        scope: s.scope,
        required: s.required,
        schema: s.schema as SetValue["value"],
        values: judged(values(name, s.was), s.schema),
      })),
      flags: Object.entries(flags).map(([name, f]) => ({
        name,
        description: f.description,
        default: f.default,
        until: f.until ?? null,
        values: values(name, f.was),
      })),
    };
  }

  /**
   * Makes one change; gives whether something changed. `now` is in seconds. `known` says whether
   * a team or a person is in the Organization; `called` is how the caller names the app.
   */
  change(
    app: string,
    change: SettingChange,
    of: {
      declared: DeclaredSettings;
      known: (kind: "team" | "person", id: string) => boolean;
      called: string;
      by: string;
      now: number;
    },
  ): boolean {
    const { name } = change;
    const setting = Object.hasOwn(of.declared.settings, name)
      ? of.declared.settings[name]
      : undefined;
    const flag = Object.hasOwn(of.declared.flags, name) ? of.declared.flags[name] : undefined;
    if (setting === undefined && flag === undefined)
      throw new SettingRefused(`${of.called} declares no setting or flag ${name}.`);
    if (change.do === "set") {
      check(change, setting?.scope ?? "flag", of.known);
      const problem = setting === undefined ? null : judgeOf(setting.schema)(change.value);
      if (problem !== null)
        throw new SettingRefused(`${name} does not take this value: ${problem}`);
    }
    const was = (setting ?? flag)?.was;
    return this.#sql.transaction(() => {
      const run = (sql: string, ...params: SqlParam[]) => this.#sql.exec(sql, params).rows;
      if (change.do === "unset")
        // Under both names: the version before must not bring back what an admin took away.
        return (
          run(
            "DELETE FROM app_setting WHERE app = ? AND name IN (?, ?) AND subject = ? RETURNING name",
            app,
            name,
            was ?? name,
            change.to,
          ).length > 0
        );
      if (was !== undefined)
        // The first change under the new name takes the others along; the old ones stay for the
        // version before.
        run(
          `INSERT INTO app_setting (app, name, subject, value, position, percent, locked, updated, updated_by)
           SELECT app, ?1, subject, value, position, percent, locked, updated, updated_by
           FROM app_setting WHERE app = ?2 AND name = ?3
             AND NOT EXISTS (SELECT 1 FROM app_setting WHERE app = ?2 AND name = ?1)`,
          name,
          app,
          was,
        );
      if (change.do === "order") {
        const kept = run(
          "SELECT subject FROM app_setting WHERE app = ? AND name = ? AND position > 0 ORDER BY position",
          app,
          name,
        ).map(([subject]) => split(String(subject))[1]);
        const missing = change.teams.find((team) => !kept.includes(team));
        if (missing !== undefined)
          throw new SettingRefused(`The team ${missing} has no value of its own for ${name}.`);
        for (const [i, team] of [...new Set([...change.teams, ...kept])].entries())
          run(
            "UPDATE app_setting SET position = ? WHERE app = ? AND name = ? AND subject = ?",
            i + 1,
            app,
            name,
            `team:${team}`,
          );
        return true;
      }
      const { to, value, percent, locked } = change;
      run(
        `INSERT INTO app_setting (app, name, subject, value, position, percent, locked, updated, updated_by)
         VALUES (?1, ?2, ?3, ?4, CASE WHEN ?3 LIKE 'team:%' THEN
           (SELECT coalesce(max(position), 0) + 1 FROM app_setting WHERE app = ?1 AND name = ?2)
           ELSE 0 END, ?5, ?6, ?7, ?8)
         ON CONFLICT (app, name, subject) DO UPDATE SET value = excluded.value,
           percent = excluded.percent, locked = excluded.locked, updated = excluded.updated,
           updated_by = excluded.updated_by`,
        app,
        name,
        to,
        JSON.stringify(value),
        percent ?? null,
        locked === true ? 1 : 0,
        of.now,
        of.by,
      );
      return true;
    });
  }

  /** The app left for good. */
  forget(app: string): void {
    this.#sql.exec("DELETE FROM app_setting WHERE app = ?", [app]);
  }
}

/**
 * Says why a value does not follow a JSON Schema; `null` when it does. What Zod checks and a JSON
 * Schema cannot say (a rule between two fields) is left to the app, which passes the value over.
 */
function judgeOf(schema: unknown): (value: unknown) => string | null {
  let read: z.ZodType;
  try {
    read = z.fromJSONSchema(schema as Parameters<typeof z.fromJSONSchema>[0]);
  } catch {
    return () => null;
  }
  return (value) => {
    const found = read.safeParse(value).error?.issues[0];
    if (found === undefined) return null;
    const at = found.path.length === 0 ? "" : ` (at ${found.path.join(".")})`;
    return `${found.message}${at}`;
  };
}

function check(
  { name, to, value, percent, locked }: Extract<SettingChange, { do: "set" }>,
  scope: SettingDeclaration["scope"] | "flag",
  known: (kind: "team" | "person", id: string) => boolean,
): void {
  const refuse = (why: string): never => {
    throw new SettingRefused(why);
  };
  if (scope === "flag" && typeof value !== "boolean")
    refuse(`${name} is a flag: it is true or false.`);
  if (percent !== undefined && !(scope === "flag" && to === "everyone" && value === true))
    refuse("Only a flag that is on for everyone opens to a part of the people.");
  if (locked === true && to !== "everyone") refuse("Only the value of everyone is locked.");
  if (to !== "everyone") {
    const [kind, id] = split(to);
    if (scope === "instance") refuse(`${name} is set for everyone only.`);
    if (scope === "team" && kind !== "team") refuse(`${name} is set for everyone or for a team.`);
    if (!known(kind as "team" | "person", id)) refuse(`There is no ${kind} ${id}.`);
  }
  if (byteLength(JSON.stringify(value)) > VALUE_BYTES) refuse("A value holds 2 KiB at most.");
}
