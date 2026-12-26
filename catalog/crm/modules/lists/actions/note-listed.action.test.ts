import { expect, test } from "vitest";

import { withDeal } from "../../../test-app.ts";
import { getList } from "../queries/get-list.query.ts";
import { addToList } from "./add-to-list.action.ts";
import { noteListed } from "./note-listed.action.ts";
import { saveList } from "./save-list.action.ts";

test("writes a few words on a company of a list", async () => {
  const { app, company } = await withDeal();
  const { id: listId } = await app.run(saveList, { name: "Renewals" });
  await app.run(addToList, { listId, companyIds: [company.id] });
  const [row] = (await app.run(getList, { listId }))!.rows;
  expect((await app.run(noteListed, { rowId: row!.id, note: "Ends Feb 28" })).note).toBe(
    "Ends Feb 28",
  );
});
