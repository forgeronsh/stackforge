import { expect, test } from "vitest";

import { withTeam } from "../../../test-app.ts";
import { statuses } from "../data/tables/statuses.table.ts";
import { editStatus } from "./edit-status.action.ts";

test("renames a status; the duplicate status keeps its name", async () => {
  const { app } = await withTeam();
  const rows = await app.rows(statuses);
  const todo = String(rows.find((s) => s.name === "Todo")!.id);
  const duplicate = String(rows.find((s) => s.family === "duplicate")!.id);
  expect((await app.run(editStatus, { statusId: todo, name: "Planned" })).name).toBe("Planned");
  await expect(app.run(editStatus, { statusId: duplicate, name: "Same" })).rejects.toMatchObject({
    code: "CONFLICT",
  });
});
