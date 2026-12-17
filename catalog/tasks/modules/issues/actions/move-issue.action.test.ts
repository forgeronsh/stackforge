import { expect, test } from "vitest";

import { withIssues } from "../../../test-app.ts";
import { addLabel } from "../../teams/actions/add-label.action.ts";
import { createTeam } from "../../teams/actions/create-team.action.ts";
import { getIssue } from "../queries/get-issue.query.ts";
import { moveIssue } from "./move-issue.action.ts";
import { updateIssue } from "./update-issue.action.ts";

test("a moved issue takes the next key of its new team, the old key still opens it", async () => {
  const { app, team, one } = await withIssues();
  const eng = await app.run(createTeam, { key: "ENG", name: "Engineering" });
  const own = await app.run(addLabel, { teamId: team.id, name: "Depot" });
  const shared = await app.run(addLabel, { name: "Customer" });
  await app.run(updateIssue, { issue: "OPS-1", labelIds: [own.id, shared.id], estimate: 3 });
  const moved = await app.run(moveIssue, { issue: "OPS-1", teamId: eng.id });
  expect(moved).toMatchObject({
    id: one.id,
    key: "ENG-1",
    teamId: eng.id,
    family: "backlog",
    labelIds: [shared.id],
    estimate: null,
  });
  expect(moved.statusId).not.toBe(one.statusId);
  expect((await app.run(getIssue, { issue: "OPS-1" })).issue.key).toBe("ENG-1");
  expect((await app.run(getIssue, { issue: "ENG-1" })).issue.id).toBe(one.id);
});
