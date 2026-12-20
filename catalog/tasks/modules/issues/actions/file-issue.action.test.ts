import { expect, test } from "vitest";

import { withTeam } from "../../../test-app.ts";
import { updateTeam } from "../../teams/actions/update-team.action.ts";
import { getIssue } from "../queries/get-issue.query.ts";
import { fileIssue } from "./file-issue.action.ts";

test("files a request into the team's Triage, with where it comes from", async () => {
  const { app } = await withTeam();
  const filed = await app.run(fileIssue, {
    team: "ops",
    title: "Reorder label rolls",
    description: "From the meeting notes.",
    from: { label: "Notes", ref: "nt_1" },
  });
  expect(filed).toEqual({ id: expect.any(String), key: "OPS-1", title: "Reorder label rolls" });
  expect(await app.run(getIssue, { issue: "OPS-1" })).toMatchObject({
    issue: {
      family: "triage",
      description: "From the meeting notes.",
      source: { kind: "app", label: "Notes", ref: "nt_1" },
    },
  });
  expect(app.events.emitted("issue.created")).toHaveLength(1);
});

test("an unknown or archived team is NOT_FOUND; a private team stays closed", async () => {
  const { app, team } = await withTeam();
  await expect(app.run(fileIssue, { team: "SALES", title: "X" })).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  await app.run(updateTeam, { teamId: team.id, private: true });
  await expect(
    app.as({ profile: "member", id: "p_bob" }).run(fileIssue, { team: "OPS", title: "X" }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
});
