import { expect, test } from "vitest";

import { mount } from "../../../test-app.ts";
import { putTeam, teamId } from "./put-team.action.ts";

test("a team's id comes from its name", () => {
  expect(teamId("Customer Success")).toBe("customer-success");
  expect(teamId("Équipe RH")).toBe("equipe-rh");
  expect(teamId("2027 hires")).toBe("team-2027-hires");
});

test("an admin makes a team, and renames it", async () => {
  const { camille, org } = mount();
  expect(await camille.run(putTeam, { name: "Sales" })).toEqual({ id: "sales", name: "Sales" });
  await camille.run(putTeam, { id: "sales", name: "Sales and partners" });
  expect(org.teams.get("sales")?.name).toBe("Sales and partners");
});
