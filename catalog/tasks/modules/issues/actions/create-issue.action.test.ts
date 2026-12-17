import { expect, test } from "vitest";

import { withTeam } from "../../../test-app.ts";
import { addLabel } from "../../teams/actions/add-label.action.ts";
import { updateTeam } from "../../teams/actions/update-team.action.ts";
import { getTeam } from "../../teams/queries/get-team.query.ts";
import { history } from "../data/tables/history.table.ts";
import { identifiers } from "../data/tables/identifiers.table.ts";
import { createIssue } from "./create-issue.action.ts";

test("files an issue with the next key of the team and its default status", async () => {
  const { app, team } = await withTeam();
  const first = await app.run(createIssue, { teamId: team.id, title: "Label printer jams" });
  const second = await app.run(createIssue, {
    teamId: team.id,
    title: "Order boxes",
    priority: 2,
    assigneeId: "p_bob",
  });
  expect(first).toMatchObject({
    key: "OPS-1",
    number: 1,
    family: "backlog",
    statusId: team.defaultStatusId,
    creatorId: "p_ada",
    subscriberIds: ["p_ada"],
    priority: 0,
  });
  expect(second).toMatchObject({ key: "OPS-2", subscriberIds: ["p_ada", "p_bob"] });
  expect(second.sortOrder).toBeGreaterThan(first.sortOrder);
  expect((await app.rows(identifiers)).map((k) => k.id)).toEqual(["OPS-1", "OPS-2"]);
  expect((await app.rows(history)).map((h) => h.kind)).toEqual(["created", "created"]);
  expect(app.events.emitted("issue.created")[1]).toMatchObject({
    key: "OPS-2",
    assigneeId: "p_bob",
    triage: false,
  });
});

test("triage: true files into Triage while the team has it on", async () => {
  const { app, team } = await withTeam();
  expect(
    (await app.run(createIssue, { teamId: team.id, title: "Gate 2", triage: true })).family,
  ).toBe("triage");
  await app.run(updateTeam, { teamId: team.id, settings: { triage: { enabled: false } } });
  expect(
    (await app.run(createIssue, { teamId: team.id, title: "Gate 3", triage: true })).family,
  ).toBe("backlog");
});

test("a started status sets startedAt; the status belongs to the team", async () => {
  const { app, team } = await withTeam();
  const { statuses } = await app.run(getTeam, { team: "OPS" });
  const progress = statuses.find((s) => s.name === "In progress")!;
  const issue = await app.run(createIssue, {
    teamId: team.id,
    title: "Now",
    statusId: progress.id,
  });
  expect(issue).toMatchObject({ family: "started", startedAt: app.clock.now() });
  await expect(
    app.run(createIssue, { teamId: team.id, title: "X", statusId: "st_nope" }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
});

test("labels, estimates and parents are checked against the team", async () => {
  const { app, team } = await withTeam();
  const type = await app.run(addLabel, { name: "Type", isGroup: true });
  const bug = await app.run(addLabel, { teamId: team.id, name: "Bug", parentId: type.id });
  const feature = await app.run(addLabel, { teamId: team.id, name: "Feature", parentId: type.id });
  await expect(
    app.run(createIssue, { teamId: team.id, title: "X", labelIds: [bug.id, feature.id] }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(
    app.run(createIssue, { teamId: team.id, title: "X", labelIds: [type.id] }),
  ).rejects.toMatchObject({ code: "INVALID_INPUT" });
  await expect(
    app.run(createIssue, { teamId: team.id, title: "X", estimate: 4 }),
  ).rejects.toMatchObject({ code: "INVALID_INPUT" });
  const parent = await app.run(createIssue, { teamId: team.id, title: "Parent", estimate: 5 });
  const child = await app.run(createIssue, {
    teamId: team.id,
    title: "Child",
    parentId: parent.key,
  });
  expect(child.parentId).toBe(parent.id);
});

test("nobody files into a private team they are not in", async () => {
  const { app, team } = await withTeam();
  await app.run(updateTeam, { teamId: team.id, private: true });
  await expect(
    app.as({ profile: "member", id: "p_bob" }).run(createIssue, { teamId: team.id, title: "X" }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(
    app.as({ profile: "viewer", id: "p_cy" }).run(createIssue, { teamId: team.id, title: "X" }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
});
