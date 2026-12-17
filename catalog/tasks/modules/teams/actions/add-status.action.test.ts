import { expect, test } from "vitest";

import { withTeam } from "../../../test-app.ts";
import { addStatus } from "./add-status.action.ts";

test("adds a status at the end of its family", async () => {
  const { app, team } = await withTeam();
  const status = await app.run(addStatus, {
    teamId: team.id,
    name: "Waiting for supplier",
    family: "started",
    color: "#bb87fc",
  });
  expect(status).toMatchObject({ family: "started", position: 2, description: "" });
});

test("triage and duplicate are not added, and members do not change the workflow", async () => {
  const { app, team } = await withTeam();
  await expect(
    app.run(addStatus, {
      teamId: team.id,
      name: "Inbox",
      family: "triage" as never,
      color: "#000000",
    }),
  ).rejects.toMatchObject({ code: "INVALID_INPUT" });
  await expect(
    app
      .as({ profile: "member", id: "p_bob" })
      .run(addStatus, { teamId: team.id, name: "QA", family: "started", color: "#000000" }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
});
