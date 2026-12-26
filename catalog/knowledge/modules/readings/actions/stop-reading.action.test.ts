import { expect, test } from "vitest";

import { withSpace } from "../../../test-app.ts";
import { listInbox } from "../../inbox/queries/list-inbox.query.ts";
import { askReading } from "./ask-reading.action.ts";
import { stopReading } from "./stop-reading.action.ts";

test("a reading that stops leaves every Inbox; a reader does not stop it", async () => {
  const { ada, bob, page } = await withSpace();
  const { id } = await page("Safety");
  const { id: reading } = await ada.run(askReading, { page: id, subject: "everyone" });
  await expect(bob.run(stopReading, { reading })).rejects.toMatchObject({ code: "FORBIDDEN" });
  await ada.run(stopReading, { reading });
  expect(await bob.run(listInbox, {})).toEqual([]);
});
