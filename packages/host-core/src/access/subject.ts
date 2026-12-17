/**
 * Who a grant is given to: everyone in the Organization, or one team. A person's subjects are
 * `everyone` and each of their teams.
 */

export const ADMIN_TEAM = "admin";
export const DEVELOPER_TEAM = "developer";

const EVERYONE = "everyone";
const TEAM_PREFIX = "team:";

/** `everyone` or `team:<id>`, as grants are keyed. */
export type Subject = "everyone" | `team:${string}`;

/** A team id: a lowercase letter, then lowercase letters, digits or `-`, 2 to 34 long. */
export function isTeamId(id: string): boolean {
  return /^[a-z][a-z0-9-]{1,33}$/.test(id) && id !== EVERYONE;
}

/** Reads `everyone` or `team:<id>`; `null` for anything else. */
export function parseSubject(text: string): Subject | null {
  if (text === EVERYONE) return EVERYONE;
  if (!text.startsWith(TEAM_PREFIX)) return null;
  return isTeamId(text.slice(TEAM_PREFIX.length)) ? (text as Subject) : null;
}

/** The subjects of a person in these teams: `everyone` first, then each valid team once, sorted. */
export function subjectsOf(teams: Iterable<string>): Subject[] {
  const ids = [...new Set([...teams].filter(isTeamId))].sort();
  return [EVERYONE, ...ids.map((id) => `${TEAM_PREFIX}${id}` as Subject)];
}
