import { expect, test } from "vitest";

import { withTeam } from "../../../test-app.ts";
import { getProject } from "../queries/get-project.query.ts";
import { createProject } from "./create-project.action.ts";
import { postUpdate } from "./post-update.action.ts";

test("an update sets the project's health; the newest comes first", async () => {
  const { app, team } = await withTeam();
  const project = await app.run(createProject, { name: "Returns 2.0", teamIds: [team.id] });
  await app.run(postUpdate, {
    projectId: project.id,
    health: "onTrack",
    body: "Procedure written.",
  });
  await app.clock.advance(86_400_000);
  await app.run(postUpdate, {
    projectId: project.id,
    health: "atRisk",
    body: "Printer still jams.",
  });
  const got = await app.run(getProject, { projectId: project.id });
  expect(got.project.health).toBe("atRisk");
  expect(got.updates.map((u) => u.body)).toEqual(["Printer still jams.", "Procedure written."]);
});
