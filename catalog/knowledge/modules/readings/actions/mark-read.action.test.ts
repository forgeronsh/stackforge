import { expect, test } from "vitest";

import { withSpace } from "../../../test-app.ts";
import { listInbox } from "../../inbox/queries/list-inbox.query.ts";
import { listReadings } from "../queries/list-readings.query.ts";
import { askReading } from "./ask-reading.action.ts";
import { markRead } from "./mark-read.action.ts";

test("what is read leaves the Inbox, and the writers see who is left", async () => {
  const { ada, cy, page } = await withSpace();
  const { id } = await page("Safety");
  await ada.run(askReading, { page: id, subject: "team:ops" });
  await cy.run(markRead, { page: id });
  await cy.run(markRead, { page: id });
  expect(await cy.run(listInbox, {})).toEqual([]);
  expect(await ada.run(listReadings, { page: id })).toMatchObject([
    { done: 1, of: 2, left: ["p_ada"] },
  ]);
});
