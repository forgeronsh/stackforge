import { readFileSync } from "node:fs";

import { expect, test } from "vitest";

import { ScimRefusal, scim, type ScimPerson, type ScimStore, type ScimTeam } from "./scim.ts";

interface Step {
  name: string;
  method: string;
  path: string;
  body?: unknown;
  status: number;
  reply: unknown;
}

const conversation = JSON.parse(
  readFileSync(new URL("../../../fixtures/scim/conversation.json", import.meta.url), "utf8"),
) as { steps: Step[] };
const BASE = "https://acme.example/scim/v2";

/** An Organization in memory: Ada, its only Admin, and an empty team. */
function organization() {
  let made = 0;
  let people: ScimPerson[] = [
    { id: "$ada", email: "ada@example.org", name: "Ada", active: true, admin: true, kept: null },
  ];
  let teams: ScimTeam[] = [{ id: "sales", name: "Sales", externalId: null, members: ["$ada"] }];
  const store: ScimStore = {
    people: () => structuredClone(people),
    savePerson(id, person) {
      const names = ["$lea", "$tom", "$zoe", "$bob"];
      const at = id ?? names[made++] ?? "";
      const before = people.find((p) => p.id === at);
      const next = { ...structuredClone(person), id: at, admin: before?.admin ?? false };
      people = before ? people.map((p) => (p.id === at ? next : p)) : [...people, next];
      if (person.email === "tom@example.org" && before === undefined)
        teams.find((t) => t.id === "sales")?.members.push(at);
      return at;
    },
    releasePerson(id) {
      people = people.map((p) => (p.id === id ? { ...p, active: false, kept: null } : p));
    },
    teams: () => structuredClone(teams).toSorted((a, b) => (a.id < b.id ? -1 : 1)),
    builtInTeams: () => [{ id: "admin", name: "Admins" }],
    saveTeam(team) {
      teams = [
        ...teams.filter((t) => t.id !== team.id),
        { ...team, members: team.members.toSorted() },
      ];
    },
    removeTeam(id) {
      teams = teams.filter((t) => t.id !== id);
    },
  };
  return (step: Pick<Step, "method" | "path" | "body">) => {
    const url = new URL(`${BASE}${step.path}`);
    const before = structuredClone({ people, teams });
    const request = {
      method: step.method,
      path: step.path.split("?")[0] ?? "",
      query: url.searchParams,
      body: step.body,
      base: BASE,
    };
    try {
      return scim(store, request);
    } catch (error) {
      if (!(error instanceof ScimRefusal)) throw error;
      ({ people, teams } = before);
      return error.reply();
    }
  };
}

test("a directory is answered, whatever its habits", () => {
  const ask = organization();
  for (const { name, status, reply, ...step } of conversation.steps) {
    const said = ask(step);
    expect({ name, status: said.status, reply: said.body }).toEqual({ name, status, reply });
  }
});
