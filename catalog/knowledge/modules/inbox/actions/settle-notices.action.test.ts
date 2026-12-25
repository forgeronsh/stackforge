import { expect, test } from "vitest";

import { withSpace } from "../../../test-app.ts";
import { addComment } from "../../comments/actions/add-comment.action.ts";
import { sharePage } from "../../pages/actions/share-page.action.ts";
import { listInbox } from "../queries/list-inbox.query.ts";
import { settleNotices } from "./settle-notices.action.ts";

test("a line dealt with leaves the Inbox, and stays in All", async () => {
  const { ada, bob, page } = await withSpace();
  const { id } = await page("Returns");
  await ada.run(sharePage, { page: id, person: "p_bob", role: "edit" });
  const [line] = await bob.run(listInbox, {});
  await ada.run(settleNotices, { notices: [line!.id] });
  expect(await bob.run(listInbox, {})).toHaveLength(1);
  await bob.run(settleNotices, { notices: [line!.id] });
  expect(await bob.run(listInbox, {})).toEqual([]);
  expect(await bob.run(listInbox, { all: true })).toMatchObject([{ id: line!.id, done: true }]);
  await bob.run(settleNotices, { notices: [line!.id], on: false });
  expect(await bob.run(listInbox, {})).toHaveLength(1);
});

test("what is said in one thread is one line, settled at once", async () => {
  const { ada, cy, page } = await withSpace();
  const { id } = await page("Returns");
  const said = await cy.run(addComment, { page: id, body: "Is rack 4 free?" });
  await cy.run(addComment, { page: id, thread: said.id, body: "It is." });
  const [line, ...others] = await ada.run(listInbox, {});
  expect(others).toEqual([]);
  await ada.run(settleNotices, { notices: [line!.id] });
  expect(await ada.run(listInbox, {})).toEqual([]);
});
