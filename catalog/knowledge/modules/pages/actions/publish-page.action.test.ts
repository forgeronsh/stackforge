import { expect, test } from "vitest";

import { people, withSpace } from "../../../test-app.ts";
import { listInbox } from "../../inbox/queries/list-inbox.query.ts";
import { readPage } from "../queries/read-page.query.ts";
import { createPage } from "./create-page.action.ts";
import { publishPage } from "./publish-page.action.ts";

test("a published page is read by everyone who opens its space", async () => {
  const { cy, bob, page } = await withSpace();
  const { id } = await page("Returns", { draft: true });
  expect(await cy.run(publishPage, { page: id })).toMatchObject({ status: "published" });
  expect(await bob.run(readPage, { page: id })).toMatchObject({ title: "Returns" });
});

test("where a second person says yes, the owner of the space publishes", async () => {
  const { ada, bob, cy, page } = await withSpace({ approval: true });
  const { id } = await page("Returns", { draft: true, by: cy });
  expect(await cy.run(publishPage, { page: id })).toMatchObject({
    status: "review",
    requestedBy: "p_cy",
  });
  await cy.run(publishPage, { page: id });
  await expect(bob.run(readPage, { page: id })).rejects.toMatchObject({ code: "NOT_FOUND" });
  expect(await ada.run(listInbox, {})).toMatchObject([{ kind: "approve", actorId: "p_cy" }]);
  expect(await ada.run(publishPage, { page: id })).toMatchObject({ status: "published" });
  expect(await ada.run(listInbox, {})).toEqual([]);
  expect(await cy.run(listInbox, {})).toMatchObject([{ kind: "approved", actorId: "p_ada" }]);
});

test("a private page goes to a space first", async () => {
  const { ada } = people();
  const { id } = await ada.run(createPage, { title: "Notes" });
  await expect(ada.run(publishPage, { page: id })).rejects.toMatchObject({ code: "CONFLICT" });
});
