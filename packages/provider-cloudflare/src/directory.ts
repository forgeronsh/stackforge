/**
 * The company's directory (SCIM 2.0) and one Organization (sf-members::directory in TypeScript):
 * its token, what it said of the members and the teams, and the store that the rules of host-core
 * (`scim`) read and write.
 */
import {
  ADMIN_TEAM,
  sha256,
  type DirectoryPerson,
  type PersonWrite,
  type ScimPerson,
  type ScimStore,
  type ScimTeam,
} from "@stackforge/host-core";

import type { DurableSqlStorage } from "./sql.ts";

export const DIRECTORY_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS sf_directory_person (
    person TEXT PRIMARY KEY REFERENCES person(id) ON DELETE CASCADE, external TEXT,
    kept TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS sf_directory_team (
    team TEXT PRIMARY KEY REFERENCES team(id) ON DELETE CASCADE, external TEXT)`,
  // Not in a backup: a restore must not bring back a token that was ended.
  `CREATE TABLE IF NOT EXISTS sf_directory_token (id INTEGER PRIMARY KEY AUTOINCREMENT,
    token_sha256 TEXT NOT NULL UNIQUE, created INTEGER NOT NULL, created_by TEXT NOT NULL,
    used INTEGER)`,
];

/** The last use of a token is written once an hour at most: a directory calls all day. */
const USED_EVERY_SECONDS = 60 * 60;

/** The directory, for the owner. */
export interface DirectoryView {
  /** When its token was made, in seconds, as every time here. */
  created: number;
  /** Its last call, to the hour. */
  used: number | null;
  people: number;
  teams: number;
}

/** What the Organization does with its members, that the directory asks for. */
export interface DirectoryMembers {
  /** Adds a member, who takes up the invitation that waits for them. */
  join(email: string, name: string | null): string;
  setActive(person: string, active: boolean): void;
  putTeam(id: string, name: string): void;
}

export class DirectoryStore implements ScimStore {
  constructor(
    private readonly sql: DurableSqlStorage["sql"],
    private readonly members: DirectoryMembers,
  ) {}

  #rows(query: string, ...params: unknown[]): unknown[][] {
    return Array.from(this.sql.exec(query, ...params).raw());
  }

  // --- the token ---

  view(): DirectoryView | null {
    const [created, used] =
      this.#rows("SELECT max(created), max(used) FROM sf_directory_token")[0] ?? [];
    if (created === null || created === undefined) return null;
    const count = (table: string) =>
      Number(this.#rows(`SELECT count(*) FROM ${table}`)[0]?.[0] ?? 0);
    return {
      created: Number(created),
      used: used === null ? null : Number(used),
      people: count("sf_directory_person"),
      teams: count("sf_directory_team"),
    };
  }

  /** Keeps a new token. The one before works until this one is used, so nothing is cut. */
  addToken(token: string, by: string, now: number): void {
    // One that was replaced before it was ever used is of no use to anyone.
    this.sql.exec("DELETE FROM sf_directory_token WHERE used IS NULL");
    this.sql.exec(
      "INSERT INTO sf_directory_token (token_sha256, created, created_by) VALUES (?, ?, ?)",
      sha256(token),
      now,
      by,
    );
  }

  /** The directory is let go: the members and the teams stay as they are. */
  endTokens(): void {
    this.sql.exec("DELETE FROM sf_directory_token");
  }

  /** Whether this is the directory's token. */
  opens(token: string, now: number): boolean {
    const row = this.#rows(
      "SELECT id, used FROM sf_directory_token WHERE token_sha256 = ?",
      sha256(token),
    )[0];
    if (row === undefined) return false;
    const [id, used] = row;
    if (used === null) this.sql.exec("DELETE FROM sf_directory_token WHERE id < ?", id);
    if (Number(used ?? 0) + USED_EVERY_SECONDS <= now)
      this.sql.exec("UPDATE sf_directory_token SET used = ? WHERE id = ?", now, id);
    return true;
  }

  /** The member the directory gave this id to, when it gave it to one alone. */
  personOf(external: string): string | null {
    const query = "SELECT person FROM sf_directory_person WHERE external = ? LIMIT 2";
    const [found, other] = this.#rows(query, external);
    return found === undefined || other !== undefined ? null : String(found[0]);
  }

  // --- the store of `scim` ---

  people(): ScimPerson[] {
    return this.#rows(
      `SELECT p.id, p.email, p.name, p.disabled, d.kept, m.team FROM person p
       LEFT JOIN sf_directory_person d ON d.person = p.id
       LEFT JOIN team_member m ON m.person = p.id AND m.team = ? ORDER BY p.id`,
      ADMIN_TEAM,
    ).map(([id, email, name, disabled, kept, admin]) => ({
      id: String(id),
      email: String(email),
      name: name === null ? null : String(name),
      active: Number(disabled) === 0,
      admin: admin !== null,
      kept: kept === null ? null : (JSON.parse(String(kept)) as DirectoryPerson),
    }));
  }

  savePerson(id: string | null, { email, name, active, kept }: PersonWrite): string {
    const person = id ?? this.members.join(email, name);
    const was = this.#rows("SELECT disabled FROM person WHERE id = ?", person)[0];
    this.sql.exec("UPDATE person SET email = ?, name = ? WHERE id = ?", email, name, person);
    if ((Number(was?.[0]) === 0) !== active) this.members.setActive(person, active);
    this.sql.exec(
      "INSERT OR REPLACE INTO sf_directory_person (person, external, kept) VALUES (?, ?, ?)",
      person,
      kept.externalId ?? null,
      JSON.stringify(kept),
    );
    return person;
  }

  releasePerson(id: string): void {
    this.members.setActive(id, false);
    this.sql.exec("DELETE FROM sf_directory_person WHERE person = ?", id);
  }

  teams(): ScimTeam[] {
    const members = new Map<string, string[]>();
    for (const [team, person] of this.#rows(
      "SELECT team, person FROM team_member ORDER BY team, person",
    ))
      members.set(String(team), [...(members.get(String(team)) ?? []), String(person)]);
    return this.#rows(
      `SELECT t.id, t.name, d.external FROM team t LEFT JOIN sf_directory_team d ON d.team = t.id
       WHERE t.built_in = 0 ORDER BY t.id`,
    ).map(([id, name, external]) => ({
      id: String(id),
      name: String(name),
      externalId: external === null ? null : String(external),
      members: members.get(String(id)) ?? [],
    }));
  }

  builtInTeams(): { id: string; name: string }[] {
    return this.#rows("SELECT id, name FROM team WHERE built_in = 1").map(([id, name]) => ({
      id: String(id),
      name: String(name),
    }));
  }

  saveTeam({ id, name, externalId, members }: ScimTeam): void {
    this.members.putTeam(id, name);
    this.sql.exec(
      "INSERT OR REPLACE INTO sf_directory_team (team, external) VALUES (?, ?)",
      id,
      externalId,
    );
    const before = new Set(
      this.#rows("SELECT person FROM team_member WHERE team = ?", id).map((r) => String(r[0])),
    );
    const after = new Set(members);
    for (const person of before)
      if (!after.has(person))
        this.sql.exec("DELETE FROM team_member WHERE team = ? AND person = ?", id, person);
    for (const person of after)
      if (!before.has(person))
        this.sql.exec("INSERT INTO team_member (team, person) VALUES (?, ?)", id, person);
  }

  removeTeam(id: string): void {
    // A team of the same id, later, is not given what this one was.
    for (const table of ["app_access", "app_setting"])
      this.sql.exec(`DELETE FROM ${table} WHERE subject = ?`, `team:${id}`);
    this.sql.exec("DELETE FROM team WHERE id = ?", id);
  }
}
