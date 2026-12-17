import { expect, test } from "vitest";

import { withTeam } from "../../../test-app.ts";
import { statuses } from "../data/tables/statuses.table.ts";
import { createTeam } from "./create-team.action.ts";
import { updateTeam } from "./update-team.action.ts";

test("the lead changes settings, which merge with the current ones", async () => {
  const { app, team } = await withTeam();
  const updated = await app.run(updateTeam, {
    teamId: team.id,
    description: "Depots and deliveries",
    settings: { cycles: { enabled: true, weeks: 1 }, autoCloseMonths: 3 },
  });
  expect(updated.description).toBe("Depots and deliveries");
  expect(updated.settings.cycles).toMatchObject({ enabled: true, weeks: 1, startDay: 1 });
  expect(updated.settings.autoCloseMonths).toBe(3);
});

test("the default status is a backlog or todo status of the team", async () => {
  const { app, team } = await withTeam();
  const rows = await app.rows(statuses);
  const todo = rows.find((s) => s.name === "Todo")!;
  const done = rows.find((s) => s.name === "Done")!;
  expect(
    (await app.run(updateTeam, { teamId: team.id, defaultStatusId: String(todo.id) }))
      .defaultStatusId,
  ).toBe(todo.id);
  await expect(
    app.run(updateTeam, { teamId: team.id, defaultStatusId: String(done.id) }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
});

test("a key stays unique, and only the lead or an admin changes the team", async () => {
  const { app, team } = await withTeam();
  await app.run(createTeam, { key: "ENG", name: "Engineering" });
  await expect(app.run(updateTeam, { teamId: team.id, key: "ENG" })).rejects.toMatchObject({
    code: "CONFLICT",
  });
  await expect(
    app.as({ profile: "member", id: "p_bob" }).run(updateTeam, { teamId: team.id, name: "X" }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
});
