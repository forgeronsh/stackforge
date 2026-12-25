import { expect, test } from "vitest";

import { withSpace } from "../../../test-app.ts";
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
