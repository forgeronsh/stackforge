import type { Person } from "@stackforge/sdk";
import { testPerson } from "@stackforge/sdk/testing";
import { expect, test } from "vitest";

import { Team, type TeamRow } from "../domain/entities/team.entity.ts";
import { teamPolicy } from "./team.policy.ts";

const who = (id: string, levels: string[] = ["read", "write"]): { person: Person } => ({
  person: testPerson(id, { levels }),
});
const team = (values: Partial<TeamRow> = {}): TeamRow =>
  Team.create({
    id: "tm_1",
    key: "OPS",
    name: "Operations",
    description: "",
    color: "#c8371e",
    private: false,
    memberIds: ["p_ada"],
    leadId: "p_ada",
    defaultStatusId: "st_1",
    settings: {},
    archivedAt: null,
    ...values,
  });
const rules = teamPolicy.rules as Record<string, (w: { person: Person }, t: TeamRow) => boolean>;

test("a private team is seen and joined by its members and admins only", () => {
  expect(rules.read!(who("p_bob"), team())).toBe(true);
  expect(rules.read!(who("p_bob"), team({ private: true }))).toBe(false);
  expect(rules.read!(who("p_ada"), team({ private: true }))).toBe(true);
  expect(rules.read!(who("p_bob", ["read", "admin"]), team({ private: true }))).toBe(true);
  expect(rules.join!(who("p_bob"), team({ private: true }))).toBe(false);
  expect(rules.file!(who("p_bob"), team({ private: true }))).toBe(false);
});

test("nobody files into an archived team", () => {
  expect(rules.file!(who("p_ada"), team({ archivedAt: new Date() }))).toBe(false);
});

test("the lead and admins manage the team", () => {
  expect(rules.manage!(who("p_ada"), team())).toBe(true);
  expect(rules.manage!(who("p_bob"), team())).toBe(false);
  expect(rules.manage!(who("p_bob", ["admin"]), team())).toBe(true);
});
