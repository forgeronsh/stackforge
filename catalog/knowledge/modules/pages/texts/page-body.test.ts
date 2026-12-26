import { expect, test } from "vitest";
import * as Y from "yjs";

import { withSpace } from "../../../test-app.ts";
import { listInbox } from "../../inbox/queries/list-inbox.query.ts";
import { setAccess } from "../../spaces/actions/set-access.action.ts";
import { restoreVersion } from "../actions/restore-version.action.ts";
import { sharePage } from "../actions/share-page.action.ts";
import { updatePage } from "../actions/update-page.action.ts";
import { visitPage } from "../actions/visit-page.action.ts";
import { writePage } from "../actions/write-page.action.ts";
import { getPage } from "../queries/get-page.query.ts";
import { listVersions } from "../queries/list-versions.query.ts";
import { readPage } from "../queries/read-page.query.ts";
import { searchPages } from "../queries/search-pages.query.ts";
import { pageBody } from "./page-body.ts";

type Who = Awaited<ReturnType<typeof withSpace>>["ada"];

/** The editor of one person on a page. */
async function editorOf(who: Who, id: string) {
  const doc = new Y.Doc();
  const read = async () => {
    const opened = (await who.run(pageBody, { do: "open", id })) as {
      update: string;
      write: boolean;
    };
    Y.applyUpdate(doc, Buffer.from(opened.update, "base64"));
    return opened.write;
  };
  const write = await read();
  const blocks = doc.getXmlFragment("default");
  const send = async (change: () => void) => {
    const before = Y.encodeStateVector(doc);
    change();
    const update = Buffer.from(Y.encodeStateAsUpdate(doc, before)).toString("base64");
    await who.run(pageBody, { do: "edit", id, update });
  };
  const line = (...content: (Y.XmlText | Y.XmlElement)[]) => {
    const block = new Y.XmlElement("paragraph");
    block.insert(0, content);
    return block;
  };
  return {
    write,
    read,
    says: () => blocks.toArray().map((block) => block.toString().replaceAll(/<[^>]+>/g, "")),
    add: (text: string) => send(() => blocks.insert(0, [line(new Y.XmlText(text))])),
    name: (person: string) =>
      send(() => {
        const ref = new Y.XmlElement("ref");
        ref.setAttribute("kind", "person");
        ref.setAttribute("id", person);
        ref.setAttribute("label", "Someone");
        blocks.insert(0, [line(new Y.XmlText("Ask "), ref)]);
      }),
  };
}

test("two people write at once: one text, one line of the history, and the search finds it", async () => {
  const { app, ada, cy, page } = await withSpace();
  const { id } = await page("Returns", { markdown: "Scan the label." });
  const [a, c] = [await editorOf(ada, id), await editorOf(cy, id)];
  await Promise.all([a.add("By Ada"), c.add("By Cy")]);
  await a.read();
  expect(a.says().toSorted()).toEqual(["By Ada", "By Cy", "Scan the label."]);
  // Read at once, kept some seconds later.
  expect((await ada.run(readPage, { page: id })).markdown).toContain("By Cy");
  expect(await ada.run(searchPages, { text: "By Cy" })).toEqual([]);
  await app.clock.advance("10 seconds");
  expect(await ada.run(searchPages, { text: "By Cy" })).toMatchObject([{ page: { id } }]);
  expect(await ada.run(getPage, { page: id })).toMatchObject({ revision: 2 });
  await a.add("Again");
  await app.clock.advance("10 seconds");
  const { versions } = await ada.run(listVersions, { page: id });
  expect(versions).toHaveLength(2);
  expect([versions[0]!.authorId, ...versions[0]!.withIds].toSorted()).toEqual(["p_ada", "p_cy"]);
});

test("opening a page changes nothing in it", async () => {
  const { app, ada, page } = await withSpace();
  const { id } = await page("Returns", { markdown: "| A | B |\n| - | - |\n| 1 | 2 |" });
  await editorOf(ada, id);
  await app.clock.advance("20 seconds");
  expect(await ada.run(getPage, { page: id })).toMatchObject({ revision: 1 });
});

test("who reads does not write, a lock holds everyone, and who loses the page loses its text", async () => {
  const { app, ada, bob, cy, page, space } = await withSpace();
  const { id } = await page("Returns", { draft: true });
  await expect(editorOf(bob, id)).rejects.toMatchObject({ code: "NOT_FOUND" });
  await ada.run(sharePage, { page: id, person: "p_bob", role: "read" });
  const reader = await editorOf(bob, id);
  expect(reader.write).toBe(false);
  await expect(reader.add("Mine")).rejects.toMatchObject({ code: "FORBIDDEN" });
  const writer = await editorOf(cy, id);
  expect(writer.write).toBe(true);
  await ada.run(updatePage, { page: id, locked: true });
  await expect(writer.add("Late")).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(await writer.read()).toBe(false);

  await cy.run(visitPage, { page: id });
  await ada.run(setAccess, { space: space.id, subject: "team:ops", role: null });
  await app.clock.advance("1 second");
  await expect(writer.read()).rejects.toMatchObject({ code: "NOT_FOUND" });
});

test("someone named while writing hears of it once, from who wrote", async () => {
  const { app, ada, cy, page } = await withSpace();
  const { id } = await page("Returns");
  const editor = await editorOf(cy, id);
  await editor.name("p_ada");
  await editor.name("p_cy");
  await app.clock.advance("10 seconds");
  await editor.add("More");
  await app.clock.advance("10 seconds");
  expect(await ada.run(listInbox, {})).toMatchObject([{ kind: "mention", actorId: "p_cy" }]);
  expect(await cy.run(listInbox, {})).toEqual([]);
});

test("a machine does not write over what someone is writing, and a version comes back on every screen", async () => {
  const { app, ada, cy, page } = await withSpace();
  const { id } = await page("Returns", { markdown: "First" });
  const editor = await editorOf(cy, id);
  await editor.add("Being written");
  const write = (revision: number) =>
    ada.run(writePage, { page: id, revision, markdown: "From a script" });
  await expect(write(1)).rejects.toMatchObject({ code: "CONFLICT" });
  await app.clock.advance("10 seconds");
  await write(2);
  await editor.read();
  expect(editor.says()).toEqual(["From a script"]);

  // What was not kept yet when someone goes back stays in the history.
  await editor.add("Last words");
  const list = async () => (await ada.run(listVersions, { page: id })).versions;
  const { undo } = await ada.run(restoreVersion, { version: (await list()).at(-1)!.id });
  await editor.read();
  expect(editor.says()).toEqual(["First"]);
  expect((await list())[0]).toMatchObject({ summary: "Back to version 1" });
  await ada.run(restoreVersion, { version: undo });
  await editor.read();
  expect(editor.says()).toEqual(["Last words", "From a script"]);
});
