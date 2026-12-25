import { expect, test } from "vitest";

import { withTeam } from "../../../test-app.ts";
import { updateTeam } from "../../teams/actions/update-team.action.ts";
import { createIssue } from "../actions/create-issue.action.ts";
import { triageQueue } from "./triage-queue.query.ts";

test("only issues in triage, oldest first, for those who see the team", async () => {
  const { app, team } = await withTeam();
  await app.clock.advance(1000);
  await app.run(createIssue, { teamId: team.id, title: "Later", triage: true });
  await app.run(createIssue, { teamId: team.id, title: "Planned" });
  expect((await app.run(triageQueue, { teamId: team.id })).map((i) => i.title)).toEqual(["Later"]);
  await app.run(updateTeam, { teamId: team.id, private: true });
  await expect(
    app.as({ profile: "member", id: "p_bob" }).run(triageQueue, { teamId: team.id }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
});
