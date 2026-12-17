import { expect, test } from "vitest";

import { withTeam } from "../../../test-app.ts";
import { addLabel } from "../actions/add-label.action.ts";
import { editLabel } from "../actions/edit-label.action.ts";
import { moveStatus } from "../actions/move-status.action.ts";
import { updateTeam } from "../actions/update-team.action.ts";
import { getTeam } from "./get-team.query.ts";

test("a team by key, with its workflow in order and the labels it can use", async () => {
  const { app, team } = await withTeam();
  await app.run(addLabel, { teamId: team.id, name: "Depot" });
  await app.run(addLabel, { name: "Customer" });
  const old = await app.run(addLabel, { teamId: team.id, name: "Old" });
  await app.run(editLabel, { labelId: old.id, archived: true });
  const { statuses } = await app.run(getTeam, { team: "ops" });
  await app.run(moveStatus, {
    statusId: statuses.find((s) => s.name === "In review")!.id,
    index: 0,
  });
  const got = await app.run(getTeam, { team: "OPS" });
  expect(got.team.id).toBe(team.id);
  expect(got.statuses.map((s) => s.name)).toEqual([
    "Triage",
    "Backlog",
    "Todo",
    "In review",
    "In progress",
    "Done",
    "Canceled",
    "Duplicate",
  ]);
  expect(got.labels.map((l) => l.name)).toEqual(["Customer", "Depot"]);
  expect((await app.run(getTeam, { team: team.id })).team.key).toBe("OPS");
});

test("a private team is hidden from those outside it", async () => {
  const { app, team } = await withTeam();
  await app.run(updateTeam, { teamId: team.id, private: true });
  await expect(
    app.as({ profile: "member", id: "p_bob" }).run(getTeam, { team: "OPS" }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(app.run(getTeam, { team: "NOPE" })).rejects.toMatchObject({ code: "NOT_FOUND" });
});
