/**
 * The machines of an Organization (sf-members::machines in TypeScript): programs with an account
 * of their own, what each may do app by app, and their keys. Only the sha256 of a key is kept.
 * They point at nobody of the directory: a machine stays when the person who made it leaves.
 */
import type { MachineChange } from "@stackforge/contracts/machines";
import {
  KEYS_PER_MACHINE,
  MACHINES_MAX,
  isMachineName,
  keyHint,
  machineKey,
  sha256,
  ulid,
  type IdPrefix,
} from "@stackforge/host-core";
import type { DurableSqlStorage } from "./sql.ts";

/** `ctx.storage.sql`. */
type Sql = DurableSqlStorage["sql"];

/** Not in a backup: a restore must not bring back a key that was ended. */
export const MACHINE_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS machine (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE,
    disabled INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL, created_by TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS machine_access (
    machine TEXT NOT NULL REFERENCES machine(id) ON DELETE CASCADE, app TEXT NOT NULL,
    levels TEXT NOT NULL, PRIMARY KEY (machine, app))`,
  `CREATE TABLE IF NOT EXISTS machine_key (id TEXT PRIMARY KEY,
    machine TEXT NOT NULL REFERENCES machine(id) ON DELETE CASCADE, key_sha256 TEXT NOT NULL UNIQUE,
    hint TEXT NOT NULL, created INTEGER NOT NULL, created_by TEXT NOT NULL,
    expires INTEGER NOT NULL, used INTEGER)`,
];

/** The last use of a key is written once an hour at most: a busy one would write on each call. */
const USED_EVERY_SECONDS = 60 * 60;
const DAY = 24 * 60 * 60;

export interface MachineView {
  id: string;
  name: string;
  disabled: boolean;
  /** Seconds since the epoch, as every time here. */
  created: number;
  /** The levels it is given, by app id. */
  access: Record<string, string[]>;
  keys: { id: string; hint: string; created: number; expires: number; used: number | null }[];
}

/** A key just made: `key` is shown once and kept nowhere. */
export interface NewKey {
  id: string;
  key: string;
  expires: number;
}

/** What a caller did wrong, in a sentence they can read. */
export class MachineError extends Error {}

export class MachineStore {
  constructor(private readonly sql: Sql) {}

  #rows(query: string, ...params: unknown[]): unknown[][] {
    return Array.from(this.sql.exec(query, ...params).raw());
  }

  #id(prefix: IdPrefix): string {
    return `${prefix}${ulid(Date.now(), crypto.getRandomValues(new Uint8Array(10)))}`;
  }

  #idOf(name: string): string {
    const row = this.#rows("SELECT id FROM machine WHERE name = ?", name)[0];
    if (row === undefined) throw new MachineError(`There is no machine ${name}.`);
    return String(row[0]);
  }

  list(): MachineView[] {
    return this.#rows("SELECT id, name, disabled, created FROM machine ORDER BY name").map(
      ([id, name, disabled, created]) => ({
        id: String(id),
        name: String(name),
        disabled: Number(disabled) === 1,
        created: Number(created),
        access: Object.fromEntries(
          this.#rows(
            "SELECT app, levels FROM machine_access WHERE machine = ? ORDER BY app",
            id,
          ).map(([app, levels]) => [String(app), JSON.parse(String(levels)) as string[]]),
        ),
        keys: this.#rows(
          `SELECT id, hint, created, expires, used FROM machine_key WHERE machine = ?
         ORDER BY created, id`,
          id,
        ).map((k) => ({
          id: String(k[0]),
          hint: String(k[1]),
          created: Number(k[2]),
          expires: Number(k[3]),
          used: k[4] === null ? null : Number(k[4]),
        })),
      }),
    );
  }

  /** Makes one change; `known` gives the id of an app and refuses a level it does not have. */
  change(
    change: MachineChange,
    by: string,
    now: number,
    known: (app: string, levels: string[]) => string,
  ): NewKey | null {
    const give = (access: Record<string, string[]>) => {
      for (const [app, levels] of Object.entries(access))
        this.#setAccess(change.name, known(app, levels), levels);
    };
    switch (change.do) {
      case "create":
        this.#create(change.name, by, now);
        give(change.access);
        return this.#addKey(change.name, change.days, by, now);
      case "access":
        give(change.access);
        return null;
      case "stop":
      case "start":
        this.sql.exec(
          "UPDATE machine SET disabled = ? WHERE id = ?",
          change.do === "stop" ? 1 : 0,
          this.#idOf(change.name),
        );
        return null;
      case "remove":
        this.sql.exec("DELETE FROM machine WHERE id = ?", this.#idOf(change.name));
        return null;
      case "add-key":
        return this.#addKey(change.name, change.days, by, now);
      case "end-key":
        this.#endKey(change.name, change.key);
        return null;
    }
  }

  #create(name: string, by: string, now: number): void {
    if (!isMachineName(name))
      throw new MachineError(
        "A machine is named with lower case letters, digits and dashes, 2 to 40 of them.",
      );
    if (this.#rows("SELECT 1 FROM machine WHERE name = ?", name).length > 0)
      throw new MachineError(`There is already a machine ${name}.`);
    if (Number(this.#rows("SELECT count(*) FROM machine")[0]?.[0]) >= MACHINES_MAX)
      throw new MachineError(`An Organization has ${MACHINES_MAX} machines at most.`);
    this.sql.exec(
      "INSERT INTO machine (id, name, created, created_by) VALUES (?, ?, ?, ?)",
      this.#id("mch_"),
      name,
      now,
      by,
    );
  }

  /** What a machine may do in an app; no level takes the app back from it. */
  #setAccess(name: string, app: string, levels: string[]): void {
    const machine = this.#idOf(name);
    this.sql.exec("DELETE FROM machine_access WHERE machine = ? AND app = ?", machine, app);
    if (levels.length > 0)
      this.sql.exec(
        "INSERT INTO machine_access (machine, app, levels) VALUES (?, ?, ?)",
        machine,
        app,
        JSON.stringify([...new Set(levels)].sort()),
      );
  }

  /** A new key beside the others, so that one replaces another without a cut. */
  #addKey(name: string, days: number, by: string, now: number): NewKey {
    const machine = this.#idOf(name);
    this.sql.exec("DELETE FROM machine_key WHERE machine = ? AND expires <= ?", machine, now);
    const held = this.#rows("SELECT count(*) FROM machine_key WHERE machine = ?", machine)[0];
    if (Number(held?.[0]) >= KEYS_PER_MACHINE)
      throw new MachineError(`A machine has ${KEYS_PER_MACHINE} keys at most: end one first.`);
    const id = this.#id("key_");
    const key = machineKey(crypto.getRandomValues(new Uint8Array(32)));
    const expires = now + days * DAY;
    this.sql.exec(
      `INSERT INTO machine_key (id, machine, key_sha256, hint, created, created_by, expires)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      id,
      machine,
      sha256(key),
      keyHint(key),
      now,
      by,
      expires,
    );
    return { id, key, expires };
  }

  #endKey(name: string, key: string): void {
    const machine = this.#idOf(name);
    const found = this.#rows(
      "SELECT 1 FROM machine_key WHERE id = ? AND machine = ?",
      key,
      machine,
    );
    if (found.length === 0) throw new MachineError(`${name} has no key ${key}.`);
    this.sql.exec("DELETE FROM machine_key WHERE id = ?", key);
  }

  /** Whose key this is, and the levels it was given in `app`; `null` when it opens nothing. */
  holder(
    key: string,
    app: string,
    now: number,
  ): { id: string; name: string; key: string; levels: string[] } | null {
    const row = this.#rows(
      `SELECT m.id, m.name, k.id, a.levels, k.used FROM machine_key k
       JOIN machine m ON m.id = k.machine
       LEFT JOIN machine_access a ON a.machine = m.id AND a.app = ?
       WHERE k.key_sha256 = ? AND k.expires > ? AND m.disabled = 0`,
      app,
      sha256(key),
      now,
    )[0];
    if (row === undefined) return null;
    if (Number(row[4] ?? 0) + USED_EVERY_SECONDS <= now)
      this.sql.exec("UPDATE machine_key SET used = ? WHERE id = ?", now, row[2]);
    return {
      id: String(row[0]),
      name: String(row[1]),
      key: String(row[2]),
      levels: row[3] === null ? [] : (JSON.parse(String(row[3])) as string[]),
    };
  }
}
