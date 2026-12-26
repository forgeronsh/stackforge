import { expect, test } from "vitest";

import { withIssues } from "../../../test-app.ts";
import { createTeam } from "../../teams/actions/create-team.action.ts";
import { updateTeam } from "../../teams/actions/update-team.action.ts";
import { createIssue } from "../actions/create-issue.action.ts";
import { trashIssue } from "../actions/trash-issue.action.ts";
import { updateIssue } from "../actions/update-issue.action.ts";
import { findIssues } from "./find-issues.query.ts";

test("finds by words, with a mistake, and by key, and says where each result opens", async () => {
  const { app } = await withIssues();
  await app.run(updateIssue, {
    issue: "OPS-2",
    title: "Gate 3 is slow",
    description: "The label printer jams on the second roll.",
  });
  expect(await app.run(findIssues, { text: "label printer" })).toEqual({
    hits: [
      {
        title: "Gate 3 is slow",
        path: "/issues/OPS-2",
        detail: "OPS-2",
        status: expect.any(String),
        excerpt: "The label printer jams on the second roll.",
        approximate: false,
      },
    ],
    more: false,
  });
  expect((await app.run(findIssues, { text: "pritner" })).hits).toContainEqual(
    expect.objectContaining({ detail: "OPS-2", approximate: true }),
  );
  expect((await app.run(findIssues, { text: "ops-3" })).hits[0]).toMatchObject({ detail: "OPS-3" });
});

test("says when there are more, and leaves out the trash and the teams a person does not read", async () => {
  const { app, team } = await withIssues();
  for (const n of [1, 2, 3])
    await app.run(createIssue, { teamId: team.id, title: `Pallet count ${n}` });
  const some = await app.run(findIssues, { text: "pallet", limit: 2 });
  expect(some.hits).toHaveLength(2);
  expect(some.more).toBe(true);

  const hr = await app.run(createTeam, { key: "HR", name: "People" });
  await app.run(createIssue, { teamId: hr.id, title: "Payslips of December" });
  await app.run(updateTeam, { teamId: hr.id, private: true });
  const bob = app.as({ profile: "member", id: "p_bob" });
  expect((await app.run(findIssues, { text: "payslips" })).hits).toHaveLength(1);
  expect((await bob.run(findIssues, { text: "payslips" })).hits).toEqual([]);
  expect((await bob.run(findIssues, { text: "hr-1" })).hits).toEqual([]);
  await app.run(trashIssue, { issue: "HR-1" });
  expect((await app.run(findIssues, { text: "payslips" })).hits).toEqual([]);
});
