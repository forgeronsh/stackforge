import { expect, test } from "vitest";

import { company } from "../../../test-app.ts";
import { saveTeam } from "./save-team.action.ts";

test("teams have one name each, in the order they came", async () => {
  const { as, team } = await company();
  const sales = await as.julie.run(saveTeam, { name: "Sales" });
  expect(sales).toMatchObject({ position: team.position + 1, minimum: null });
  await expect(as.julie.run(saveTeam, { name: "sales" })).rejects.toMatchObject({
    code: "CONFLICT",
  });
  const saved = await as.julie.run(saveTeam, { id: sales.id, name: "Sales", minimum: 3 });
  expect(saved.minimum).toBe(3);
  await expect(as.tom.run(saveTeam, { name: "Mine" })).rejects.toMatchObject({ code: "FORBIDDEN" });
});
