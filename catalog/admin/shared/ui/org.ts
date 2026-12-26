// The Organization as the pages read it: its people, teams and apps in one object, and who opens
// what, worked out from the grants the server keeps (`everyone`, `team:<id>`, `person:<id>`). Nothing is decided
// here: the server checks every call.
import { useQuery, type ResultOf } from "@stackforge/sdk/pages";

import type { listApps } from "../../modules/apps/index.ts";
import type { listMarketplace } from "../../modules/marketplace/index.ts";
import type { listMembers, listTeams } from "../../modules/people/index.ts";
import type { Names } from "./audit-words.ts";

export type PersonView = ResultOf<typeof listMembers>["people"][number];
export type InvitationView = ResultOf<typeof listMembers>["invitations"][number];
export type TeamView = ResultOf<typeof listTeams>["teams"][number];
export type AppView = ResultOf<typeof listApps>[number];
export type Grant = AppView["access"][number]["grant"];
export type Market = ResultOf<typeof listMarketplace>;
export type MarketApp = Market["apps"][number];

/** The team that administers the Organization: being in it is the Admin role. */
export const ADMIN_TEAM = "admin";
export const EVERYONE = "everyone";
/** The teams every Organization has: they keep their name. */
export const BUILT_IN: ReadonlySet<string> = new Set([ADMIN_TEAM, "developer"]);

export interface Org {
  people: PersonView[];
  invitations: InvitationView[];
  teams: TeamView[];
  apps: AppView[];
  market: Market;
}

/** What was read last, shown at once when another page opens while it reads again. */
const last: { [K in "members" | "teams" | "apps" | "market"]?: unknown } = {};
function kept<T>(key: keyof typeof last, data: T | undefined): T | undefined {
  if (data !== undefined) last[key] = data;
  return last[key] as T | undefined;
}

/** Reads the Organization, as an admin. `org` is null until every part is there. */
export function useOrg(): { org: Org | null; error: Error | undefined } {
  const members = useQuery<typeof listMembers>("people.members", {});
  const teams = useQuery<typeof listTeams>("people.teams", {});
  const apps = useQuery<typeof listApps>("apps.list", {});
  const market = useQuery<typeof listMarketplace>("marketplace.list", {});
  const m = kept("members", members.data);
  const t = kept("teams", teams.data);
  const a = kept("apps", apps.data);
  const k = kept("market", market.data);
  return {
    org:
      m && t && a && k
        ? {
            people: m.people.toSorted((x, y) => personName(x).localeCompare(personName(y))),
            invitations: m.invitations,
            teams: t.teams.toSorted(
              (x, y) =>
                Number(y.id === ADMIN_TEAM) - Number(x.id === ADMIN_TEAM) ||
                x.name.localeCompare(y.name),
            ),
            apps: a.toSorted(
              (x, y) => Number(isSystem(x)) - Number(isSystem(y)) || x.name.localeCompare(y.name),
            ),
            market: k,
          }
        : null,
    error: members.error ?? teams.error ?? apps.error ?? market.error,
  };
}

/** Reads what a member may: the Marketplace, in the same shape, with nobody and nothing else. */
export function useMarketOnly(): { org: Org | null; error: Error | undefined } {
  const market = useQuery<typeof listMarketplace>("marketplace.list", {});
  const data = kept("market", market.data);
  return {
    org: data ? { people: [], invitations: [], teams: [], apps: [], market: data } : null,
    error: market.error,
  };
}

export const personName = (p: { name: string | null; email: string }) => p.name || p.email;
export const firstName = (p: { name: string | null; email: string }) =>
  p.name?.split(" ")[0] || p.email;
export const nameOf = (org: Org, id: string) => {
  const person = org.people.find((p) => p.id === id);
  return person ? personName(person) : "Someone who left";
};

/** The apps every Organization runs: they open to people without a role to give. */
export const isSystem = (app: Pick<AppView, "app_id">) =>
  app.app_id === "forgeron.hub" || app.app_id === "forgeron.admin";
/** The apps people are given a role in. */
export const givenApps = (org: Org) => org.apps.filter((a) => !isSystem(a));

/** The address of a Marketplace app in these pages: `forgeron.tasks` is `tasks`. */
export const marketSlug = (appId: string) => appId.replace(/^forgeron\./, "").replaceAll(".", "-");
export const aboutOf = (org: Org, app: AppView) =>
  org.market.apps.find((m) => m.app_id === app.app_id)?.summary ?? "";
export const makerOf = (appId: string) =>
  appId.startsWith("forgeron.") ? "Forgeron" : "Your Organization";
/** The same inside a sentence: "By Forgeron", "Made by your Organization". */
export const byMaker = (appId: string) => makerOf(appId).replace(/^Your/, "your");

/* ---- roles ---- */

/** The grant of `subject` in the app, or null when it gets nothing. */
export const grantOf = (app: AppView, subject: string): Grant | null => {
  const grant = app.access.find((line) => line.subject === subject)?.grant ?? null;
  return grant === null || grant.kind === "none" ? null : grant;
};

/** A grant as the value of a picker: a role's name, `all`, `custom`; and back. */
export const valueOf = (grant: Grant | null): string | null =>
  grant === null || grant.kind === "none"
    ? null
    : grant.kind === "profile"
      ? `role:${grant.profile}`
      : grant.kind;
export const grantFrom = (value: string | null): Grant =>
  value === "all"
    ? { kind: "all" }
    : value?.startsWith("role:")
      ? { kind: "profile", profile: value.slice(5) }
      : { kind: "none" };

export const levelsOf = (app: AppView, grant: Grant): string[] =>
  grant.kind === "all"
    ? app.levels
    : grant.kind === "custom"
      ? grant.levels
      : grant.kind === "profile"
        ? (app.profiles.find((p) => p.name === grant.profile)?.levels ?? [])
        : [];

/** The roles of an app from the lightest to the fullest, as people choose them. */
export const rolesOf = (app: AppView) =>
  app.profiles.toSorted((a, b) => a.levels.length - b.levels.length);

export const roleName = (app: AppView, grant: Grant | null): string => {
  if (grant === null || grant.kind === "none") return "No access";
  if (grant.kind === "all") return "Full access";
  if (grant.kind === "custom") return "Custom";
  return app.profiles.find((p) => p.name === grant.profile)?.label ?? "A role that is gone";
};

const LEVELS: Record<string, string> = {
  read: "Read",
  write: "Create and change",
  delete: "Delete",
  admin: "Change the settings of the app",
};
/** What a level lets do, in words; an app's own level by its name. */
export const levelWords = (level: string) =>
  LEVELS[level] ?? level.charAt(0).toUpperCase() + level.slice(1).replaceAll(/[-_]/g, " ");

export const subjectName = (org: Org, subject: string) =>
  subject === EVERYONE
    ? "Everyone"
    : subject.startsWith("person:")
      ? nameOf(org, subject.slice(7))
      : (org.teams.find((t) => `team:${t.id}` === subject)?.name ?? subject.slice(5));

/** The active people a subject stands for. */
export const standsFor = (org: Org, subject: string): PersonView[] =>
  subject === EVERYONE
    ? active(org)
    : subject.startsWith("person:")
      ? active(org).filter((p) => `person:${p.id}` === subject)
      : inTeam(org, subject.slice(5));

/* ---- who opens what ---- */

export interface Way {
  subject: string;
  grant: Grant;
  /** When it ends by itself. */
  until?: string | undefined;
}
/** Whoever opens apps: a person, or an invitation, which has no access of its own. */
export type Opener = Pick<PersonView, "teams" | "disabled"> & { id?: string };

/** Why a person opens an app: "Like everyone", "From Sales, and given to them until Jan 3". */
export function because(org: Org, list: Way[]): string {
  const teams = list.filter((w) => w.subject.startsWith("team:"));
  const own = list.find((w) => w.subject.startsWith("person:"));
  const words = [
    list.some((w) => w.subject === EVERYONE) ? "like everyone" : null,
    teams.length ? `from ${teams.map((w) => subjectName(org, w.subject)).join(" and ")}` : null,
    own ? `given to them${own.until ? ` until ${dayIn(own.until)}` : ""}` : null,
  ]
    .filter((w) => w !== null)
    .join(", and ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Every way a person gets into an app, the one that gives the most first. */
export function ways(person: Opener, app: AppView): Way[] {
  if (person.disabled) return [];
  const mine = new Set([EVERYONE, ...person.teams.map((t) => `team:${t}`), `person:${person.id}`]);
  return app.access
    .filter((line) => mine.has(line.subject) && levelsOf(app, line.grant).length > 0)
    .toSorted((a, b) => levelsOf(app, b.grant).length - levelsOf(app, a.grant).length);
}

export const appsOf = (org: Org, person: Opener) =>
  givenApps(org).filter((app) => ways(person, app).length > 0);
export const peopleOf = (org: Org, app: AppView) =>
  org.people.filter((p) => ways(p, app).length > 0);
export const active = (org: Org) => org.people.filter((p) => !p.disabled);
export const inTeam = (org: Org, team: string) => active(org).filter((p) => p.teams.includes(team));
export const isAdmin = (p: Pick<PersonView, "teams">) => p.teams.includes(ADMIN_TEAM);

/* ---- what waits ---- */

export interface Ask {
  app: MarketApp;
  people: string[];
  notes: Array<{ person: string; note: string }>;
  at: string;
}

/** The requests for apps, one line per app, the latest first. */
export function asks(market: Market): Ask[] {
  const byApp = new Map<string, Ask>();
  for (const r of market.requests.toSorted((a, b) => (a.requested_at < b.requested_at ? -1 : 1))) {
    const app = market.apps.find((a) => a.app_id === r.app_id);
    if (app === undefined || app.installed) continue;
    const ask = byApp.get(r.app_id) ?? { app, people: [], notes: [], at: r.requested_at };
    ask.people.push(r.person);
    if (r.note) ask.notes.push({ person: r.person, note: r.note });
    ask.at = r.requested_at;
    byApp.set(r.app_id, ask);
  }
  return [...byApp.values()].toSorted((a, b) => (a.at < b.at ? 1 : -1));
}

/** "Jules Petit would like Helpdesk", "Jules and 2 others would like Helpdesk". */
export function askTitle(org: Org, ask: Ask): string {
  const first = org.people.find((p) => p.id === ask.people[0]);
  const others = ask.people.length - 1;
  const who = !first
    ? "Someone"
    : others === 0
      ? personName(first)
      : `${firstName(first)} and ${plural(others, "other")}`;
  return `${who} would like ${ask.app.name}`;
}

/** The Organization's page in the Forgeron Cloud console; null on a server of one's own. */
export function consoleUrl(hub: string | null | undefined): string | null {
  if (!hub || !URL.canParse(hub)) return null;
  const [handle, ...domain] = new URL(hub).hostname.split(".");
  return domain.join(".") === "forgeron.run" ? `https://console.forgeron.sh/orgs/${handle}` : null;
}

/* ---- words ---- */

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const people = (n: number) => plural(n, "person", "people");

const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
/** The day of a date as people say it: Today, Yesterday, Dec 12. */
export function dayOf(at: string, now = new Date()): string {
  const date = new Date(at);
  const days = Math.round((day(now) - day(date)) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
}
/** The same inside a sentence: "since yesterday", "since Dec 12". */
export const dayIn = (at: string, now = new Date()) =>
  dayOf(at, now).replace(/^[TY]/, (letter) => letter.toLowerCase());
export const timeOf = (at: string) =>
  new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
/** A moment in a list: the time today, the day before. */
export const momentOf = (at: string, now = new Date()) =>
  dayOf(at, now) === "Today" ? timeOf(at) : dayOf(at, now);

/** How the audit log names what it points at: an app by its address or its id, a team, a person. */
export const namesOf = (org: Org): Names => ({
  app: (id) => appBy(org, id)?.name ?? org.market.apps.find((a) => a.app_id === id)?.name ?? id,
  team: (id) => org.teams.find((t) => t.id === id)?.name ?? id,
  person: (id) => nameOf(org, id),
});
export const appBy = (org: Org, id: string) => org.apps.find((a) => a.id === id || a.app_id === id);
