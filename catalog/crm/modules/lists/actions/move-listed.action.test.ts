import { expect, test } from "vitest";

import { mount } from "../../../test-app.ts";
import { createCompany } from "../../records/actions/create-company.action.ts";
import { getList } from "../queries/get-list.query.ts";
import { addToList } from "./add-to-list.action.ts";
import { moveListed } from "./move-listed.action.ts";
import { saveList } from "./save-list.action.ts";

test("moves a company to a step, above another one", async () => {
  const app = mount();
  const ids = [];
  for (const name of ["A", "B", "C"]) ids.push((await app.run(createCompany, { name })).id);
  const { id: listId, steps } = await app.run(saveList, { name: "Fair" });
  await app.run(addToList, { listId, companyIds: ids });
  const read = async () => (await app.run(getList, { listId }))!.rows;
  const [a, , c] = await read();
  await app.run(moveListed, { rowId: c!.id, stepId: steps[0]!.id, beforeId: a!.id });
  expect((await read()).map((r) => r.company.name)).toEqual(["C", "A", "B"]);
  await app.run(moveListed, { rowId: c!.id, stepId: steps[1]!.id });
  expect((await read()).map((r) => r.company.name)).toEqual(["A", "B", "C"]);
  await expect(app.run(moveListed, { rowId: c!.id, stepId: "none" })).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
});
