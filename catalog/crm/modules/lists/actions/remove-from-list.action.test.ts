import { expect, test } from "vitest";

import { withDeal } from "../../../test-app.ts";
import { getList } from "../queries/get-list.query.ts";
import { addToList } from "./add-to-list.action.ts";
import { removeFromList } from "./remove-from-list.action.ts";
import { saveList } from "./save-list.action.ts";

test("a company taken out can be put back, or added again", async () => {
  const { app, company } = await withDeal();
  const { id: listId } = await app.run(saveList, { name: "Renewals" });
  const companyIds = [company.id];
  const count = async () => (await app.run(getList, { listId }))!.rows.length;
  await app.run(addToList, { listId, companyIds });
  const { rowIds } = await app.run(removeFromList, { listId, companyIds });
  expect(await count()).toBe(0);
  await app.run(removeFromList, { listId, restore: rowIds });
  expect(await count()).toBe(1);
  await app.run(removeFromList, { listId, companyIds });
  await app.run(addToList, { listId, companyIds });
  expect(await count()).toBe(1);
});
