import { expect, test } from "vitest";

import { withSpace } from "../../../test-app.ts";
import { listInbox } from "../../inbox/queries/list-inbox.query.ts";
import { readPage } from "../queries/read-page.query.ts";
import { verifyPage } from "./verify-page.action.ts";

test("its owner vouches for a page, and is asked again when the time comes", async () => {
  const { app, ada, page } = await withSpace();
  const { id } = await page("Returns");
  expect(await ada.run(verifyPage, { page: id })).toMatchObject({
    verifiedBy: "p_ada",
    verifiedUntil: new Date("2027-07-01T09:00:00Z"),
  });
  expect(await ada.run(listInbox, {})).toEqual([]);
  app.clock.set("2027-07-02T09:00:00Z");
  expect(await ada.run(listInbox, {})).toMatchObject([{ kind: "verify", page: { id } }]);
  expect(await ada.run(readPage, { page: id })).toMatchObject({ late: true });
  await ada.run(verifyPage, { page: id });
  expect(await ada.run(listInbox, {})).toEqual([]);
});

test("someone else, or a draft, is refused", async () => {
  const { ada, cy, page } = await withSpace();
  const { id } = await page("Returns");
  await expect(cy.run(verifyPage, { page: id })).rejects.toMatchObject({ code: "FORBIDDEN" });
  const draft = await page("Cold chain", { draft: true });
  await expect(ada.run(verifyPage, { page: draft.id })).rejects.toMatchObject({
    code: "CONFLICT",
  });
});
