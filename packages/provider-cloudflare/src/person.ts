/**
 * A person of the Organization whose data is asked for, or erased: what the Org Host itself holds
 * of them, and what each app answered. The apps hold the rest (`person.ask`, C4).
 */
import type { PersonAskReply } from "@stackforge/contracts/host-api";

/** Who a person erased becomes, as in the apps (`FORMER_MEMBER` of the SDK). */
const FORMER_MEMBER = "per_former";

type AppReport = Omit<Extract<PersonAskReply, { state: "report" }>, "state">;
type AppCopy = Omit<Extract<PersonAskReply, { state: "copy" }>, "state">;

/** An app that could not say, or erase, what it holds of the person; `why`, for the owner. */
export interface AppUnable {
  app: string;
  why: string;
}

/** What erasing a person does, or did. */
export interface PersonErasure {
  person: { id: string; email: string; name: string | null };
  apps: Record<string, AppReport>;
  unable: AppUnable[];
  /** Whether they are erased from the Organization itself: not while an app was unable to. */
  erased: boolean;
}

/** The copy of what an Organization holds of a person. */
export interface PersonExport {
  person: Record<string, unknown>;
  apps: Record<string, AppCopy>;
  unable: AppUnable[];
}

const rows = (storage: DurableObjectStorage, sql: string, ...params: unknown[]) =>
  storage.sql.exec(sql, ...params).toArray();

/** What the Organization itself holds of a person, for the copy they ask for: never a secret. */
export function memberCopy(storage: DurableObjectStorage, id: string): Record<string, unknown> {
  const [member] = rows(
    storage,
    "SELECT id, kind, email, phone, name, locale, time_zone, disabled, created FROM person WHERE id = ?",
    id,
  );
  const of = (sql: string) => rows(storage, sql, id);
  return {
    ...member,
    teams: of("SELECT team FROM team_member WHERE person = ? ORDER BY team").map((r) => r["team"]),
    sessions: of("SELECT method, created, touched, expires FROM org_session WHERE person = ?"),
    passkeys: of("SELECT created, used FROM sf_passkey WHERE person = ?"),
    secrets: of("SELECT app, name, updated FROM sf_vault WHERE person = ? ORDER BY app, name"),
    notifications: of(
      "SELECT app, title, body, link, created, read FROM notification WHERE person = ? ORDER BY id",
    ),
    mails: of("SELECT app, message, mail FROM message_mail WHERE person = ? ORDER BY app, message"),
    pushes: of(
      "SELECT app, message, push FROM message_push WHERE person = ? ORDER BY app, message",
    ),
    devices: of("SELECT label, created FROM device WHERE person = ? ORDER BY created"),
    settings: of(
      "SELECT app, name, value, updated FROM app_setting WHERE subject = 'person:' || ? ORDER BY app, name",
    ),
    company: of("SELECT issuer, subject, created FROM sf_company_link WHERE person = ?"),
    directory: of("SELECT kept FROM sf_directory_person WHERE person = ?").map(
      (r) => JSON.parse(String(r["kept"])) as unknown,
    ),
    requests: of("SELECT app, note, requested FROM sf_app_request WHERE person = ?"),
  };
}

/**
 * Erases a person from the Organization itself, in one transaction of the caller: who they are,
 * their phone, teams, sessions, devices, passkeys, connections, secrets, settings, notifications,
 * mail and push choices. What they made for the others (an invitation, a machine) stays, made by a
 * former member.
 */
export function forgetMember(storage: DurableObjectStorage, id: string): void {
  const [member] = rows(storage, "SELECT email FROM person WHERE id = ?", id);
  if (member !== undefined)
    for (const table of ["invitation", "sign_in_code", "sign_in_rate", "sf_mail_blocked"])
      storage.sql.exec(`DELETE FROM ${table} WHERE email = ?`, member["email"]);
  storage.sql.exec("DELETE FROM sign_in_rate WHERE email = ?", `phone:${id}`);
  for (const table of ["sf_vault", "sf_mcp_log", "message_mail", "message_push"])
    storage.sql.exec(`DELETE FROM ${table} WHERE person = ?`, id);
  storage.sql.exec("DELETE FROM app_setting WHERE subject = ?", `person:${id}`);
  for (const [table, column] of [
    ["invitation", "invited_by"],
    ["sf_vault", "updated_by"],
    ["app_setting", "updated_by"],
    ["machine", "created_by"],
    ["machine_key", "created_by"],
    ["webhook_out", "created_by"],
  ])
    storage.sql.exec(`UPDATE ${table} SET ${column} = ? WHERE ${column} = ?`, FORMER_MEMBER, id);
  // The rest points at them, and goes with them.
  storage.sql.exec("DELETE FROM person WHERE id = ?", id);
}
