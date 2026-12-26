import { expect, test } from "vitest";

import { withSpace } from "../../../test-app.ts";
import { askReading } from "./ask-reading.action.ts";
import { markRead } from "./mark-read.action.ts";
import { remindReaders } from "./remind-readers.action.ts";

test("only those who have not read hear of it again", async () => {
  const { ada, bob, cy, page } = await withSpace();
  const { id } = await page("Safety");
  const { id: reading } = await ada.run(askReading, { page: id, subject: "everyone" });
  await cy.run(markRead, { page: id });
  expect(await ada.run(remindReaders, { reading })).toEqual({ reminded: 2 });
  const again = ada.outbox["in-app"].filter((m) => JSON.stringify(m.content).includes("Still"));
  expect(again).toHaveLength(2);
  await expect(bob.run(remindReaders, { reading })).rejects.toMatchObject({ code: "FORBIDDEN" });
});
