import { expect, test } from "vitest";

import { withDeal } from "../../../test-app.ts";
import { getList } from "../queries/get-list.query.ts";
import { addToList } from "./add-to-list.action.ts";
import { saveList } from "./save-list.action.ts";
import { trashList } from "./trash-list.action.ts";

test("a list comes back with its companies", async () => {
  const { app, company } = await withDeal();
  const { id: listId } = await app.run(saveList, { name: "Renewals" });
  await app.run(addToList, { listId, companyIds: [company.id] });
  await app.run(trashList, { listId });
  expect(await app.run(getList, { listId })).toBeNull();
  await app.run(trashList, { listId, trashed: false });
  expect((await app.run(getList, { listId }))!.rows).toHaveLength(1);
});
