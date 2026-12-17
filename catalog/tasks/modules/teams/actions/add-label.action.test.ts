import { expect, test } from "vitest";

import { withTeam } from "../../../test-app.ts";
import { addLabel } from "./add-label.action.ts";

test("a member adds labels to a team, an admin to the whole app", async () => {
  const { app, team } = await withTeam();
  const bob = app.as({ profile: "member", id: "p_bob" });
  const bug = await bob.run(addLabel, { teamId: team.id, name: "Bug", color: "#eb5757" });
  expect(bug).toMatchObject({ teamId: team.id, name: "Bug", isGroup: false, parentId: null });
  await expect(bob.run(addLabel, { name: "Customer" })).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  expect((await app.run(addLabel, { name: "Customer" })).teamId).toBeNull();
});

test("names are unique per team, case aside", async () => {
  const { app, team } = await withTeam();
  await app.run(addLabel, { teamId: team.id, name: "Bug" });
  await expect(app.run(addLabel, { teamId: team.id, name: "bug" })).rejects.toMatchObject({
    code: "CONFLICT",
  });
  await app.run(addLabel, { name: "Safety" });
  await expect(app.run(addLabel, { name: "SAFETY" })).rejects.toMatchObject({ code: "CONFLICT" });
});

test("a label goes into a group of its team or of the app", async () => {
  const { app, team } = await withTeam();
  const type = await app.run(addLabel, { name: "Type", isGroup: true });
  const bug = await app.run(addLabel, { teamId: team.id, name: "Bug", parentId: type.id });
  expect(bug.parentId).toBe(type.id);
  const plain = await app.run(addLabel, { teamId: team.id, name: "Depot" });
  await expect(
    app.run(addLabel, { teamId: team.id, name: "Feature", parentId: plain.id }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
});
