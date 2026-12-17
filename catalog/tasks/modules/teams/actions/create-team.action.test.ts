import { expect, test } from "vitest";

import { mount } from "../../../test-app.ts";
import { statuses } from "../data/tables/statuses.table.ts";
import { createTeam } from "./create-team.action.ts";

test("creates a team with the default workflow, led by its creator", async () => {
  const app = mount();
  const team = await app.run(createTeam, { key: "ops", name: "Operations" });
  expect(team).toMatchObject({
    key: "OPS",
    name: "Operations",
    memberIds: ["p_ada"],
    leadId: "p_ada",
    private: false,
    archivedAt: null,
  });
  const rows = await app.rows(statuses);
  expect(rows.map((s) => [s.name, s.family, s.position])).toEqual([
    ["Triage", "triage", 0],
    ["Backlog", "backlog", 0],
    ["Todo", "unstarted", 0],
    ["In progress", "started", 0],
    ["In review", "started", 1],
    ["Done", "completed", 0],
    ["Canceled", "canceled", 0],
    ["Duplicate", "duplicate", 0],
  ]);
  expect(rows.find((s) => s.id === team.defaultStatusId)?.name).toBe("Backlog");
  expect(app.events.emitted("team.created")).toEqual([
    { id: team.id, key: "OPS", name: "Operations" },
  ]);
});

test("refuses a key already taken, and a member who is not admin", async () => {
  const app = mount();
  await app.run(createTeam, { key: "OPS", name: "Operations" });
  await expect(app.run(createTeam, { key: "ops", name: "Other" })).rejects.toMatchObject({
    code: "CONFLICT",
  });
  await expect(
    app.as({ profile: "member", id: "p_bob" }).run(createTeam, { key: "ENG", name: "Engineering" }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
});
