import { expect, test } from "vitest";

import { withTeam } from "../../../test-app.ts";
import { updateTeam } from "../../teams/actions/update-team.action.ts";
import { listCycles } from "../queries/list-cycles.query.ts";
import { scheduleCycles } from "./schedule-cycles.action.ts";

test("a team with cycles gets the current one and three ahead, from the last Monday", async () => {
  const { app, team } = await withTeam();
  expect(await app.run(scheduleCycles, { teamId: team.id })).toEqual({
    completed: [],
    created: [],
  });
  await app.run(updateTeam, { teamId: team.id, settings: { cycles: { enabled: true } } });
  const { created } = await app.run(scheduleCycles, { teamId: team.id });
  expect(created.map((c) => [c.number, c.startsAt.toISOString()])).toEqual([
    [1, "2026-12-27T23:00:00.000Z"],
    [2, "2027-01-10T23:00:00.000Z"],
    [3, "2027-01-24T23:00:00.000Z"],
    [4, "2027-02-07T23:00:00.000Z"],
  ]);
  const { cycles, currentId } = await app.run(listCycles, { teamId: team.id });
  expect(currentId).toBe(created[0]!.id);
  expect(cycles.map((c) => c.number)).toEqual([4, 3, 2, 1]);
  expect((await app.run(scheduleCycles, { teamId: team.id })).created).toEqual([]);
});

test("ended cycles complete, and only the lead or an admin asks", async () => {
  const { app, team } = await withTeam();
  await app.run(updateTeam, { teamId: team.id, settings: { cycles: { enabled: true } } });
  await app.run(scheduleCycles, { teamId: team.id });
  app.clock.set("2027-01-12T09:00:00Z");
  const { completed, created } = await app.run(scheduleCycles, { teamId: team.id });
  expect(completed.map((c) => c.number)).toEqual([1]);
  expect(created.map((c) => c.number)).toEqual([5]);
  expect(app.events.emitted("cycle.completed")).toEqual([
    { cycleId: completed[0]!.id, teamId: team.id, nextCycleId: expect.any(String) },
  ]);
  await expect(
    app.as({ profile: "member", id: "p_bob" }).run(scheduleCycles, { teamId: team.id }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
});
