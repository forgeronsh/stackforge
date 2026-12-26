import { expect, test } from "vitest";

import { company } from "../../../test-app.ts";
import { removeTeam } from "./remove-team.action.ts";
import { saveTeam } from "./save-team.action.ts";
import { overview } from "../queries/overview.query.ts";

test("only an empty team goes", async () => {
  const { as, team } = await company();
  await expect(as.julie.run(removeTeam, { id: team.id })).rejects.toMatchObject({
    code: "CONFLICT",
  });
  const { id } = await as.julie.run(saveTeam, { name: "Sales" });
  await as.julie.run(removeTeam, { id });
  expect((await as.tom.run(overview, {})).teams.map((t) => t.name)).toEqual(["Operations"]);
});
