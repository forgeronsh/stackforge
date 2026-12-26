import { expect, test } from "vitest";

import { withTeam } from "../../../test-app.ts";
import { addLabel } from "../actions/add-label.action.ts";
import { updateTeam } from "../actions/update-team.action.ts";
import { lookup } from "./lookup.query.ts";

test("teams, statuses and labels, without what a private team hides", async () => {
  const { app, team } = await withTeam();
  await app.run(addLabel, { teamId: team.id, name: "Depot" });
  await app.run(addLabel, { name: "Customer" });
  const mine = await app.run(lookup, {});
  expect(mine.teams.map((t) => t.key)).toEqual(["OPS"]);
  expect(mine.admin).toBe(true);
  expect(mine.statuses[0]?.family).toBe("triage");
  expect(mine.labels.map((l) => l.name)).toEqual(["Customer", "Depot"]);
  await app.run(updateTeam, { teamId: team.id, private: true });
  const bob = await app.as({ profile: "member", id: "p_bob" }).run(lookup, {});
  expect(bob.admin).toBe(false);
  expect(bob.teams).toEqual([]);
  expect(bob.statuses).toEqual([]);
  expect(bob.labels.map((l) => l.name)).toEqual(["Customer"]);
});
