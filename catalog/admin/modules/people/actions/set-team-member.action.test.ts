import { expect, test } from "vitest";

import { JULES, mount } from "../../../test-app.ts";
import { listTeams } from "../queries/list-teams.query.ts";
import { putTeam } from "./put-team.action.ts";
import { setTeamMember } from "./set-team-member.action.ts";

test("an admin makes a team and puts a person in it", async () => {
  const { camille, org } = mount();
  expect(await camille.run(putTeam, { name: "Sales" })).toEqual({ id: "sales", name: "Sales" });
  await camille.run(setTeamMember, { team: "sales", person: JULES, member: true });
  const { teams } = await camille.run(listTeams, {});
  expect(teams.find((t) => t.id === "sales")?.people).toEqual([JULES]);
  expect(org.people.get(JULES)?.teams).toEqual(["sales"]);
  await camille.run(setTeamMember, { team: "sales", person: JULES, member: false });
  expect(org.people.get(JULES)?.teams).toEqual([]);
});
