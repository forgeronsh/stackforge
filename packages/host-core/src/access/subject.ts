/**
 * Who a grant is given to: everyone in the Organization, one team, or one person. A person's
 * subjects are `everyone`, each of their teams, and themselves.
 */

export const ADMIN_TEAM = "admin";
export const DEVELOPER_TEAM = "developer";

const EVERYONE = "everyone";
const TEAM_PREFIX = "team:";
const PERSON_PREFIX = "person:";

/** `everyone`, `team:<id>` or `person:<id>`, as grants are keyed. */
export type Subject = "everyone" | `team:${string}` | `person:${string}`;

/** A team id: a lowercase letter, then lowercase letters, digits or `-`, 2 to 34 long. */
export function isTeamId(id: string): boolean {
  return /^[a-z][a-z0-9-]{1,33}$/.test(id) && id !== EVERYONE;
}

/** A person id: letters, digits, `_`, `-`, `.` or `@`, 1 to 128 long. */
const isPersonId = (id: string): boolean => /^[A-Za-z0-9_.@-]{1,128}$/.test(id);

/** Reads `everyone`, `team:<id>` or `person:<id>`; `null` for anything else. */
export function parseSubject(text: string): Subject | null {
  if (text === EVERYONE) return EVERYONE;
  if (text.startsWith(PERSON_PREFIX))
    return isPersonId(text.slice(PERSON_PREFIX.length)) ? (text as Subject) : null;
  if (!text.startsWith(TEAM_PREFIX)) return null;
  return isTeamId(text.slice(TEAM_PREFIX.length)) ? (text as Subject) : null;
}

/**
 * The subjects of `person` in these teams: `everyone` first, then each valid team once, sorted,
 * then themselves.
 */
export function subjectsOf(teams: Iterable<string>, person?: string): Subject[] {
  const ids = [...new Set([...teams].filter(isTeamId))].sort();
  return [
    EVERYONE,
    ...ids.map((id) => `${TEAM_PREFIX}${id}` as Subject),
    ...(person !== undefined && isPersonId(person) ? [`${PERSON_PREFIX}${person}` as Subject] : []),
  ];
}
