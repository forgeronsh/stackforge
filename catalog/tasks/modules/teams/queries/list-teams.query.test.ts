import { expect, test } from "vitest";

import { mount } from "../../../test-app.ts";
import { archiveTeam } from "../actions/archive-team.action.ts";
import { createTeam } from "../actions/create-team.action.ts";
import { listTeams } from "./list-teams.query.ts";

test("lists the teams a person can see, by name", async () => {
  const app = mount();
  await app.run(createTeam, { key: "OPS", name: "Operations" });
  await app.run(createTeam, { key: "HR", name: "Human resources", private: true });
  const eng = await app.run(createTeam, { key: "ENG", name: "Engineering" });
  await app.run(archiveTeam, { teamId: eng.id });
  const bob = app.as({ profile: "member", id: "p_bob" });
  expect((await bob.run(listTeams, {})).map((t) => t.key)).toEqual(["OPS"]);
  expect((await bob.run(listTeams, { archived: true })).map((t) => t.key)).toEqual(["ENG", "OPS"]);
  expect((await app.run(listTeams, {})).map((t) => t.key)).toEqual(["HR", "OPS"]);
  expect(await bob.run(listTeams, { mine: true })).toEqual([]);
});
