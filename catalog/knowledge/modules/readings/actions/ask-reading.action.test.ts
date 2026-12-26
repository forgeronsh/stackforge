import { expect, test } from "vitest";

import { withSpace } from "../../../test-app.ts";
import { listInbox } from "../../inbox/queries/list-inbox.query.ts";
import { listReadings } from "../queries/list-readings.query.ts";
import { askReading } from "./ask-reading.action.ts";

test("a team is asked to read a page: each one finds it in their Inbox", async () => {
  const { ada, bob, cy, page } = await withSpace();
  const { id } = await page("Safety");
  await ada.run(askReading, { page: id, subject: "team:ops", dueOn: "2027-01-20" });
  expect(await cy.run(listInbox, {})).toMatchObject([
    { kind: "read", actorId: "p_ada", dueOn: "2027-01-20", page: { title: "Safety" } },
  ]);
  expect(await bob.run(listInbox, {})).toEqual([]);
  expect(await bob.run(listReadings, { page: id })).toEqual([]);
  expect(await ada.run(listReadings, { page: id })).toMatchObject([
    // Who asks their own team is not asked.
    { mine: false, done: 1, of: 2, left: ["p_cy"] },
  ]);
  expect(ada.outbox["in-app"]).toMatchObject([{ content: { title: "To read: Safety" } }]);
});

test("asking again changes the day, and a draft or a reader asks nothing", async () => {
  const { ada, bob, page } = await withSpace();
  const { id } = await page("Safety");
  const ask = (dueOn: string | null) =>
    ada.run(askReading, { page: id, subject: "everyone", dueOn });
  const first = await ask(null);
  expect(await ask("2027-02-01")).toMatchObject({ id: first.id, dueOn: "2027-02-01" });
  await expect(bob.run(askReading, { page: id, subject: "p_ada" })).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  const draft = await page("Cold chain", { draft: true });
  await expect(ada.run(askReading, { page: draft.id, subject: "everyone" })).rejects.toMatchObject({
    code: "CONFLICT",
  });
});
