import { expect, test } from "vitest";

import { withTeam } from "../../../test-app.ts";
import { addLabel } from "./add-label.action.ts";
import { editLabel } from "./edit-label.action.ts";

test("renames, archives and restores a label", async () => {
  const { app, team } = await withTeam();
  const bug = await app.run(addLabel, { teamId: team.id, name: "Bug" });
  expect((await app.run(editLabel, { labelId: bug.id, name: "Bugs" })).name).toBe("Bugs");
  const archived = await app.run(editLabel, { labelId: bug.id, archived: true });
  expect(archived.archivedAt).toEqual(app.clock.now());
  await expect(app.run(editLabel, { labelId: bug.id, name: "X" })).rejects.toMatchObject({
    code: "CONFLICT",
  });
  const back = await app.run(editLabel, { labelId: bug.id, archived: false, color: "#000000" });
  expect(back).toMatchObject({ archivedAt: null, color: "#000000" });
});

test("labels of the whole app are changed by admins only", async () => {
  const { app } = await withTeam();
  const customer = await app.run(addLabel, { name: "Customer" });
  await expect(
    app.as({ profile: "member", id: "p_bob" }).run(editLabel, { labelId: customer.id, name: "X" }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
});
