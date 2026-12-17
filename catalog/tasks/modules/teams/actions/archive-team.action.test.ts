import { expect, test } from "vitest";

import { withTeam } from "../../../test-app.ts";
import { archiveTeam } from "./archive-team.action.ts";

test("an admin archives and restores a team, on the record", async () => {
  const { app, team } = await withTeam();
  const archived = await app.run(archiveTeam, { teamId: team.id });
  expect(archived.archivedAt).toEqual(app.clock.now());
  expect((await app.run(archiveTeam, { teamId: team.id, restore: true })).archivedAt).toBeNull();
  expect(app.records.map((r) => r.event)).toEqual(["team.archived", "team.restored"]);
  await expect(
    app.as({ profile: "member", id: "p_bob" }).run(archiveTeam, { teamId: team.id }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
});
