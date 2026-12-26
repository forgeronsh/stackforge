import { expect, test } from "vitest";

import { mount } from "../../../test-app.ts";
import { archiveTeam } from "../actions/archive-team.action.ts";
import { createTeam } from "../actions/create-team.action.ts";
import { fileableTeams } from "./fileable-teams.query.ts";

test("only the teams the person can file in, by key and name", async () => {
  const app = mount();
  await app.run(createTeam, { key: "OPS", name: "Operations" });
  await app.run(createTeam, { key: "HR", name: "Human resources", private: true });
  const old = await app.run(createTeam, { key: "OLD", name: "Old" });
  await app.run(archiveTeam, { teamId: old.id });
  const bob = app.as({ profile: "member", id: "p_bob" });
  expect(await bob.run(fileableTeams, {})).toEqual([{ key: "OPS", name: "Operations" }]);
  expect((await app.run(fileableTeams, {})).map((t) => t.key)).toEqual(["HR", "OPS"]);
});
