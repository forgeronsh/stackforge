import { expect, test } from "vitest";

import { withDeal } from "../../../test-app.ts";
import { getLists } from "../queries/get-lists.query.ts";
import { addToList } from "./add-to-list.action.ts";
import { saveList } from "./save-list.action.ts";

test("a company is in a list once", async () => {
  const { app, company } = await withDeal();
  const { id: listId } = await app.run(saveList, { name: "Renewals" });
  const input = { listId, companyIds: [company.id] };
  expect(await app.run(addToList, input)).toEqual({ added: [company.id] });
  expect(await app.run(addToList, input)).toEqual({ added: [] });
  expect((await app.run(getLists, { companyId: company.id })).in).toEqual([listId]);
});
