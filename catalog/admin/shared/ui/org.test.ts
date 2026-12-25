import { describe, expect, it } from "vitest";

import {
  appsOf,
  askTitle,
  asks,
  consoleUrl,
  dayOf,
  grantFrom,
  grantOf,
  marketSlug,
  peopleOf,
  roleName,
  valueOf,
  ways,
  type AppView,
  type Market,
  type Org,
  type PersonView,
} from "./org.ts";

const person = (id: string, teams: string[] = [], disabled = false): PersonView => ({
  id,
  email: `${id}@moreau.fr`,
  name: `${id.charAt(0).toUpperCase()}${id.slice(1)} Petit`,
  kind: "member",
  teams,
  disabled,
});
const app = (id: string, access: AppView["access"]): AppView => ({
  id,
  app_id: `forgeron.${id}`,
  name: id,
  version: "1.0.0",
  levels: ["read", "write", "delete", "admin"],
  profiles: [
    { name: "reader", label: "Reader", levels: ["read"], default: false },
    { name: "writer", label: "Writer", levels: ["read", "write"], default: true },
  ],
  access,
  installed: true,
  waiting: false,
});
const tasks = app("tasks", [
  { subject: "everyone", grant: { kind: "profile", profile: "reader" } },
  { subject: "team:sales", grant: { kind: "profile", profile: "writer" } },
  { subject: "team:admin", grant: { kind: "all" } },
]);
const crm = app("crm", [{ subject: "team:sales", grant: { kind: "all" } }]);
const market = (requests: Market["requests"]): Market => ({
  apps: ["helpdesk", "crm"].map((id) => ({
    app_id: `forgeron.${id}`,
    name: id,
    summary: "",
    version: "1.0.0",
    publisher: "forgeron",
    permissions: [],
    installed: id === "crm",
    requested: false,
    requests: 0,
  })),
  requests,
});
const org: Org = {
  people: [person("jules"), person("lea", ["sales"]), person("hugo", ["sales"], true)],
  invitations: [],
  teams: [{ id: "sales", name: "Sales", people: ["lea", "hugo"] }],
  apps: [tasks, crm, app("hub", [])],
  market: market([]),
};

describe("who opens what", () => {
  it("adds up what everyone gets and what each team gives, the most first", () => {
    expect(ways(org.people[1]!, tasks).map((w) => w.subject)).toEqual(["team:sales", "everyone"]);
    expect(ways(org.people[0]!, tasks).map((w) => w.subject)).toEqual(["everyone"]);
    expect(appsOf(org, org.people[1]!).map((a) => a.id)).toEqual(["tasks", "crm"]);
  });
  it("gives nothing to an account that is turned off", () => {
    expect(ways(org.people[2]!, tasks)).toEqual([]);
    expect(peopleOf(org, crm).map((p) => p.id)).toEqual(["lea"]);
  });
  it("leaves out the apps of the system, which open to everyone", () => {
    expect(appsOf(org, org.people[0]!).map((a) => a.id)).toEqual(["tasks"]);
  });
});

describe("a grant in a picker", () => {
  it("goes there and back", () => {
    for (const grant of [
      { kind: "all" } as const,
      { kind: "profile", profile: "reader" } as const,
    ]) {
      expect(grantFrom(valueOf(grant))).toEqual(grant);
    }
    expect(grantFrom(null)).toEqual({ kind: "none" });
    expect(valueOf({ kind: "none" })).toBeNull();
  });
  it("reads a grant of nothing as no grant", () => {
    expect(grantOf(app("x", [{ subject: "everyone", grant: { kind: "none" } }]), "everyone")).toBe(
      null,
    );
  });
  it("names the role the app declares", () => {
    expect(roleName(tasks, { kind: "profile", profile: "writer" })).toBe("Writer");
    expect(roleName(tasks, { kind: "profile", profile: "gone" })).toBe("A role that is gone");
    expect(roleName(tasks, null)).toBe("No access");
  });
});

describe("the requests that wait", () => {
  const at = (n: number) => `2026-12-2${n}T09:00:00Z`;
  const asked = (app_id: string, who: string, n: number, note = "") => ({
    app_id,
    person: who,
    note,
    requested_at: at(n),
  });
  it("groups them by app, and drops the ones already answered by an install", () => {
    const waiting = asks(
      market([
        asked("forgeron.helpdesk", "lea", 2, "For the mails"),
        asked("forgeron.crm", "lea", 3),
        asked("forgeron.helpdesk", "jules", 1),
      ]),
    );
    expect(waiting).toHaveLength(1);
    expect(waiting[0]).toMatchObject({ people: ["jules", "lea"], at: at(2) });
    expect(waiting[0]?.notes).toEqual([{ person: "lea", note: "For the mails" }]);
    expect(askTitle(org, waiting[0]!)).toBe("Jules and 1 other would like helpdesk");
  });
});

it("links the console of an Organization on Forgeron Cloud, and of no other", () => {
  expect(consoleUrl("https://atelier.forgeron.run/")).toBe(
    "https://console.forgeron.sh/orgs/atelier",
  );
  expect(consoleUrl("https://hub.moreau.fr/")).toBeNull();
  expect(consoleUrl("https://a.forgeron.run.evil.test/")).toBeNull();
  expect(consoleUrl(null)).toBeNull();
});

it("says a day as people do", () => {
  const now = new Date(2026, 11, 25, 10);
  expect(dayOf(new Date(2026, 11, 25, 1).toISOString(), now)).toBe("Today");
  expect(dayOf(new Date(2026, 11, 24, 23).toISOString(), now)).toBe("Yesterday");
  expect(dayOf(new Date(2026, 11, 12).toISOString(), now)).toBe("Dec 12");
  expect(dayOf(new Date(2025, 11, 12).toISOString(), now)).toBe("Dec 12, 2025");
});

it("makes an address without a dot", () => {
  expect(marketSlug("forgeron.tasks")).toBe("tasks");
  expect(marketSlug("acme.field.notes")).toBe("acme-field-notes");
});
