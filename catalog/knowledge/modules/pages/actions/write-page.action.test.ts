import { expect, test } from "vitest";

import { withSpace } from "../../../test-app.ts";
import { listInbox } from "../../inbox/queries/list-inbox.query.ts";
import { getPage } from "../queries/get-page.query.ts";
import { listVersions } from "../queries/list-versions.query.ts";
import { searchPages } from "../queries/search-pages.query.ts";
import { updatePage } from "./update-page.action.ts";
import { writePage } from "./write-page.action.ts";

test("a save on an older text is refused, and nothing is lost", async () => {
  const { ada, cy, page } = await withSpace();
  const { id } = await page("Returns");
  const first = await ada.run(writePage, { page: id, revision: 1, markdown: "By Ada" });
  expect(first.revision).toBe(2);
  await expect(
    cy.run(writePage, { page: id, revision: 1, markdown: "By Cy" }),
  ).rejects.toMatchObject({ code: "CONFLICT", details: { data: { revision: 2 } } });
  expect(await cy.run(getPage, { page: id })).toMatchObject({
    revision: 2,
    page: { editedBy: "p_ada" },
  });
});

test("what one person writes without a pause is one line of the history", async () => {
  const { app, ada, cy, page } = await withSpace();
  const { id } = await page("Returns", { markdown: "Scan the label." });
  let revision = 1;
  const write = async (who: typeof ada, markdown: string) => {
    ({ revision } = await who.run(writePage, { page: id, revision, markdown }));
  };
  await write(ada, "Scan the label.\n\nOn Sat");
  await write(ada, "Scan the label.\n\nOn Saturdays, use rack 4.");
  await write(cy, "Scan the label.\n\nOn Saturdays, use rack 5.");
  app.clock.jump("2 hours");
  await write(cy, "On Saturdays, use rack 5.");
  const { versions } = await ada.run(listVersions, { page: id });
  expect(versions.map((v) => [v.number, v.authorId, v.summary])).toEqual([
    [4, "p_cy", "Removed “Scan the label.”"],
    [3, "p_cy", "Changed to “5”"],
    [2, "p_ada", "Added “On Saturdays, use rack 4.”"],
    [1, "p_ada", "Created the page"],
  ]);
});

test("the search finds the words and shows them, only in the pages a person opens", async () => {
  const { ada, bob, page } = await withSpace();
  const { id } = await page("Returns", { draft: true });
  await ada.run(writePage, { page: id, revision: 1, markdown: "Put it on the grey rack." });
  const found = await ada.run(searchPages, { text: "grey rack" });
  expect(found).toMatchObject([{ page: { id } }]);
  expect(found[0]?.excerpt).toContain("grey");
  expect(await bob.run(searchPages, { text: "grey rack" })).toEqual([]);
});

test("someone named for the first time hears of it, once, if they open the page", async () => {
  const { ada, bob, cy, page } = await withSpace();
  const { id } = await page("Returns", { draft: true });
  const markdown = "Ask [Cy](person:p_cy) or [Bob](person:p_bob).";
  await ada.run(writePage, { page: id, revision: 1, markdown });
  await ada.run(writePage, { page: id, revision: 2, markdown: `${markdown} Soon.` });
  expect(await cy.run(listInbox, {})).toMatchObject([{ kind: "mention", actorId: "p_ada" }]);
  expect(await bob.run(listInbox, {})).toEqual([]);
  expect(ada.outbox["in-app"]).toMatchObject([
    { content: { title: "Ada Martin mentions you in Returns", link: `/p/${id}` } },
  ]);
});

test("a reader does not write, and nobody writes a locked page", async () => {
  const { ada, bob, page } = await withSpace();
  const { id } = await page("Returns");
  const write = (who: typeof ada) => who.run(writePage, { page: id, revision: 1, markdown: "New" });
  await expect(write(bob)).rejects.toMatchObject({ code: "FORBIDDEN" });
  await ada.run(updatePage, { page: id, locked: true });
  await expect(write(ada)).rejects.toMatchObject({ code: "CONFLICT" });
});
