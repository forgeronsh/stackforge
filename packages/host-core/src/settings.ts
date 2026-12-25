import type { GivenSetting } from "@stackforge/contracts/host-api";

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
    const [kind, id] = [to.slice(0, to.indexOf(":")), to.slice(to.indexOf(":") + 1)];
    return kind === "team" ? person.teams.includes(id) : id === person.id;
  });
}
