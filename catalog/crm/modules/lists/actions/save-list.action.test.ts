import { expect, test } from "vitest";

import { withDeal } from "../../../test-app.ts";
import { getList } from "../queries/get-list.query.ts";
import { addToList } from "./add-to-list.action.ts";
import { saveList } from "./save-list.action.ts";

test("a new list has steps; one deleted sends its companies to the first", async () => {
  const { app, company } = await withDeal();
  const list = await app.run(saveList, { name: "Renewals" });
  expect(list.steps.map((s) => s.name)).toEqual(["To do", "In progress", "Done"]);
  await app.run(addToList, { listId: list.id, companyIds: [company.id] });
  const next = await app.run(saveList, {
    listId: list.id,
    steps: [{ name: "Offer sent" }, list.steps[2]!],
  });
  expect(next).toMatchObject({
    name: "Renewals",
    steps: [{ name: "Offer sent" }, { name: "Done" }],
  });
  const read = await app.run(getList, { listId: list.id });
  expect(read!.rows[0]).toMatchObject({ stepId: next.steps[0]!.id, company: { name: "Transalp" } });
});
