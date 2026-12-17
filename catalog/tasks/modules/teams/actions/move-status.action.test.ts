import { expect, test } from "vitest";

import { withTeam } from "../../../test-app.ts";
import { statuses } from "../data/tables/statuses.table.ts";
import { moveStatus } from "./move-status.action.ts";

test("moves a status inside its family and renumbers the others", async () => {
  const { app } = await withTeam();
  const review = String((await app.rows(statuses)).find((s) => s.name === "In review")!.id);
  const moved = await app.run(moveStatus, { statusId: review, index: 0 });
  expect(moved.map((s) => [s.name, s.position])).toEqual([
    ["In review", 0],
    ["In progress", 1],
  ]);
  const rows = await app.rows(statuses);
  expect(rows.find((s) => s.name === "In progress")!.position).toBe(1);
});
