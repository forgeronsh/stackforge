// The documents that several people edit: what is kept, who may open them, what the app reads.
import { prosemirrorJSONToYDoc, yXmlFragmentToProsemirrorJSON } from "@tiptap/y-tiptap";
import { Schema } from "prosemirror-model";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";

import { action, app, document, one, table, z, type RichText } from "./index.ts";
import { fromBase64, toBase64 } from "./runtime/base64.ts";
import { FIELD, richTextOf, wordsOf, writeRichText } from "./runtime/document-text.ts";

import { testApp } from "./testing.ts";

const wiki = app({
  id: "moreau.wiki",
  name: "Wiki",
  modules: ["pages"],
  permissions: { "data.app.private": {} },
} as never);
const spaces = table("spaces", { row: z.object({ id: z.string() }) });
const pages = table("pages", {
  row: z.object({
    id: z.string(),
    title: z.string(),
    text: z.string().nullable(),
    old: z.string().nullable(),
    hidden: z.boolean(),
    locked: z.boolean(),
    spaceId: z.string().nullable(),
  }),
  relations: { space: one("spaces", { by: "spaceId", onDelete: "cascade" }) },
});
const paragraph = (text: string): RichText => ({
  type: "paragraph",
  content: [{ type: "text", text }],
});
const runs: { id: string; people: string[] }[] = [];
const body = document(
  {
    name: "pages.body",
    description: "The text of a page.",
    access: "read",
    write: "write",
    table: "pages",
  },
  {
    open: async ({ id }, ctx) => {
      const page = await ctx["pages"].get(id);
      return page.hidden ? false : page.locked ? "read" : "write";
    },
    start: async ({ id }, ctx) => {
      const { old } = await ctx["pages"].get(id);
      return old === null ? null : { type: "doc", content: [paragraph(old)] };
    },
    saved: async ({ id, people }, ctx) => {
      runs.push({ id, people });
      await ctx["pages"].patch(id, { text: await body.text(ctx, id) });
    },
  },
);
const share = action(
  {
    name: "pages.share",
    description: "Hides or shows a page.",
    access: "write",
    input: z.object({ id: z.string(), hidden: z.boolean() }),
  },
  async ({ id, hidden }, ctx) => {
    await ctx["pages"].patch(id, { hidden });
    await body.recheck(ctx, id);
  },
);
const rewrite = action(
  {
    name: "pages.rewrite",
    description: "Writes a page.",
    access: "write",
    input: z.object({ id: z.string(), lines: z.array(z.string()) }),
  },
  async ({ id, lines }, ctx) => {
    await body.write(ctx, id, { type: "doc", content: lines.map(paragraph) });
  },
);
const remove = action(
  {
    name: "spaces.remove",
    description: "Deletes a space and its pages.",
    access: "write",
    input: z.object({ id: z.string() }),
  },
  async ({ id }, ctx) => {
    await ctx["spaces"].delete(id);
  },
);

const mount = () =>
  testApp({ app: wiki, definitions: [{ spaces, pages, body, share, rewrite, remove }] });
type App = ReturnType<typeof mount>;
const page = (t: App, values = {}) =>
  t.seed(
    pages as never,
    {
      id: "p1",
      text: null,
      old: null,
      hidden: false,
      locked: false,
      spaceId: null,
      ...values,
    } as never,
  );
const person = (t: App, id: string, levels = ["read", "write"]) => t.as({ id, levels });

/** A change that adds one paragraph to what `doc` has. */
function typed(doc: Y.Doc, text: string): string {
  const before = Y.encodeStateVector(doc);
  const p = new Y.XmlElement("paragraph");
  p.insert(0, [new Y.XmlText(text)]);
  doc.getXmlFragment(FIELD).push([p]);
  return toBase64(Y.encodeStateAsUpdate(doc, before));
}
type Opened = { write: boolean; update: string; key: string };
const open = async (t: App, id = "p1") =>
  (await t.run(body, { do: "open", id })) as unknown as Opened;
const edit = (t: App, update: string, id = "p1") => t.run(body, { do: "edit", id, update });
const wordsIn = (update: string) => {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, fromBase64(update));
  return wordsOf(richTextOf(doc)).split("\n");
};
const sql = async (t: App, text: string) => {
  const answer = await t.host.call({
    op: "database.query",
    resource: "main",
    args: { sql: text, params: [] },
    ctx: { request_id: "rows" },
  } as never);
  if (!answer.ok) throw new Error(JSON.stringify(answer.error));
  return (answer.result as { rows: unknown[][] }).rows;
};

describe("a document", () => {
  it("merges what two people wrote at the same time, and tells it on its channel", async () => {
    const t = mount();
    await page(t);
    const [ada, bob] = [person(t, "ada"), person(t, "bob")];
    const opened = await open(ada);
    expect(opened).toMatchObject({ write: true, key: "0.p1" });
    const listener = await bob.join("pages-body", { key: "0.p1" });
    await Promise.all([
      edit(ada, typed(new Y.Doc(), "From Ada")),
      edit(bob, typed(new Y.Doc(), "From Bob")),
    ]);
    expect(wordsIn((await open(bob)).update).toSorted()).toEqual(["From Ada", "From Bob"]);
    expect(listener.messages.map((m) => [m.event, m.from])).toEqual([
      ["edit", null],
      ["edit", null],
    ]);
    expect(wordsIn((listener.messages[0]!.data as { update: string }).update)).toHaveLength(1);
  });

  it("gives only what the page does not have yet", async () => {
    const t = mount();
    await page(t);
    const mine = new Y.Doc();
    await edit(t, typed(mine, "a".repeat(5000)));
    await edit(t, typed(new Y.Doc(), "New"));
    const have = toBase64(Y.encodeStateVector(mine));
    const { update } = (await t.run(body, { do: "open", id: "p1", have })) as unknown as Opened;
    expect(update.length).toBeLessThan(200);
    Y.applyUpdate(mine, fromBase64(update));
    expect(wordsOf(richTextOf(mine))).toContain("New");
  });

  it("asks the app and the levels who may open it, and who may write", async () => {
    const t = mount();
    await page(t);
    await page(t, { id: "p2", hidden: true });
    await page(t, { id: "p3", locked: true });
    const reader = person(t, "rea", ["read"]);
    expect((await open(reader)).write).toBe(false);
    await expect(edit(reader, typed(new Y.Doc(), "x"))).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(open(t, "p2")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(open(t, "none")).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await open(t, "p3")).write).toBe(false);
    await expect(edit(t, typed(new Y.Doc(), "x"), "p3")).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(open(person(t, "out", []))).rejects.toMatchObject({ code: "FORBIDDEN" });
    for (const key of ["0.p2", "1.p1", "p1", undefined])
      await expect(reader.join("pages-body", { ...(key ? { key } : {}) })).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
  });

  it("follows the rights of its table", async () => {
    const mine = table(
      "pages",
      { row: z.object({ id: z.string(), owner: z.string(), open: z.boolean() }) },
      {
        read: ({ person }) => ({ OR: [{ owner: person.id }, { open: true }] }),
        write: ({ person }) => ({ owner: person.id }),
      },
    );
    const seen: unknown[] = [];
    const text = document(
      { name: "pages.body", description: "It.", access: "read", write: "write", table: "pages" },
      { saved: async ({ id }, ctx) => void seen.push(await ctx["pages"].get(id)) },
    );
    const t = testApp({ app: wiki, definitions: [{ mine, text }] });
    await t.seed(mine as never, { id: "p1", owner: "ada", open: true } as never);
    await t.seed(mine as never, { id: "p2", owner: "ada", open: false } as never);
    const [ada, bob] = [person(t, "ada"), person(t, "bob")];
    expect(await ada.run(text, { do: "open", id: "p2" })).toMatchObject({ write: true });
    expect(await bob.run(text, { do: "open", id: "p1" })).toMatchObject({ write: false });
    await expect(bob.run(text, { do: "open", id: "p2" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    const update = typed(new Y.Doc(), "x");
    await expect(bob.run(text, { do: "edit", id: "p1", update })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await ada.run(text, { do: "edit", id: "p2", update });
    await t.clock.advance("10 seconds");
    expect(seen).toMatchObject([{ id: "p2" }]);
  });

  it("stops telling the changes to someone it is no longer shared with", async () => {
    const t = mount();
    await page(t);
    const listener = await person(t, "bob").join("pages-body", { key: "0.p1" });
    await t.run(share, { id: "p1", hidden: true });
    await t.run(share, { id: "p1", hidden: false });
    expect(listener.messages.map((m) => m.event)).toEqual(["moved"]);
    await edit(t, typed(new Y.Doc(), "Secret"));
    expect(listener.messages).toHaveLength(1);
    expect((await open(t)).key).toBe("2.p1");
  });

  it("refuses what is not a change of Yjs", async () => {
    const t = mount();
    await page(t);
    for (const update of ["!!", toBase64(new Uint8Array([9, 9, 9, 9]))])
      await expect(edit(t, update)).rejects.toMatchObject({ code: "INVALID_INPUT" });
    expect(await sql(t, "SELECT count(*) FROM _sf_doc_update")).toEqual([[0]]);
  });

  it("puts its changes together when they are many, and loses none", async () => {
    const t = mount();
    await page(t);
    const doc = new Y.Doc();
    for (let i = 0; i < 130; i += 1) await edit(t, typed(doc, `Line ${i}`));
    const [[rows]] = (await sql(t, "SELECT count(*) FROM _sf_doc_update")) as [[number]];
    expect(rows).toBeLessThan(40);
    expect(wordsIn((await open(t)).update)).toHaveLength(130);
  });

  it("cuts a long one in pieces the database takes", async () => {
    const t = mount();
    await page(t);
    const doc = new Y.Doc();
    for (let i = 0; i < 4; i += 1) await edit(t, typed(doc, String(i).repeat(700_000)));
    const sizes = (await sql(t, "SELECT part, length(data) FROM _sf_doc_update ORDER BY id")) as [
      number | null,
      number,
    ][];
    expect(sizes.some(([part]) => part === 1)).toBe(true);
    expect(Math.max(...sizes.map(([, size]) => size))).toBeLessThanOrEqual(1_048_576);
    expect(wordsIn((await open(t)).update).map((l) => l.length)).toEqual(Array(4).fill(700_000));
  });

  it("starts with what the app gives, once", async () => {
    const t = mount();
    await page(t, { old: "Before" });
    const [a, b] = await Promise.all([open(person(t, "ada", ["read"])), open(t)]);
    expect(wordsIn(a.update)).toEqual(["Before"]);
    expect(wordsIn(b.update)).toEqual(["Before"]);
    expect(wordsIn((await open(t)).update)).toEqual(["Before"]);
  });

  it("runs `saved` once for the changes of ten seconds, with who made them", async () => {
    const t = mount();
    await page(t);
    runs.length = 0;
    await edit(person(t, "ada"), typed(new Y.Doc(), "One"));
    await edit(person(t, "bob"), typed(new Y.Doc(), "Two"));
    expect(runs).toEqual([]);
    await t.clock.advance("10 seconds");
    expect(runs).toEqual([{ id: "p1", people: ["ada", "bob"] }]);
    const [row] = await t.rows(pages as never);
    expect(String(row!["text"]).split("\n").toSorted()).toEqual(["One", "Two"]);
    await edit(person(t, "bob"), typed(new Y.Doc(), "Three"));
    await t.clock.advance("20 seconds");
    expect(runs[1]).toEqual({ id: "p1", people: ["bob"] });
    expect(runs).toHaveLength(2);
  });

  it("goes away with its row, however the row goes", async () => {
    const t = mount();
    await t.seed(spaces as never, { id: "s1" } as never);
    await page(t, { spaceId: "s1" });
    await page(t, { id: "p2" });
    await edit(t, typed(new Y.Doc(), "Gone"));
    await edit(t, typed(new Y.Doc(), "Stays"), "p2");
    await t.run(remove, { id: "s1" });
    expect(await sql(t, "SELECT key FROM _sf_doc")).toEqual([["p2"]]);
    expect(await sql(t, "SELECT key FROM _sf_doc_update")).toEqual([["p2"]]);
  });

  it("forgets a person erased before `saved` ran", async () => {
    const t = mount();
    await page(t);
    runs.length = 0;
    await edit(person(t, "ada"), typed(new Y.Doc(), "One"));
    await t.people.erase("ada");
    expect(await sql(t, 'SELECT "table", people FROM _sf_doc')).toEqual([
      ["pages", '{"per_former":1}'],
    ]);
    await t.clock.advance("10 seconds");
    expect(runs).toEqual([{ id: "p1", people: ["per_former"] }]);
  });

  it("lets the app write, as one more change that keeps the same blocks", async () => {
    const t = mount();
    await page(t);
    const ada = new Y.Doc();
    await t.run(rewrite, { id: "p1", lines: ["Title", "Middle", "End"] });
    Y.applyUpdate(ada, fromBase64((await open(t)).update));
    // Ada writes in the last block while the app changes the one in the middle.
    const before = Y.encodeStateVector(ada);
    const last = ada.getXmlFragment(FIELD).get(2) as Y.XmlElement;
    (last.get(0) as Y.XmlText).insert(3, "ing");
    await t.run(rewrite, { id: "p1", lines: ["Title", "New", "Other", "End"] });
    await edit(t, toBase64(Y.encodeStateAsUpdate(ada, before)));
    expect(wordsIn((await open(t)).update)).toEqual(["Title", "New", "Other", "Ending"]);
  });
});

describe("the text of a document", () => {
  const schema = new Schema({
    nodes: {
      doc: { content: "block+" },
      paragraph: { group: "block", content: "inline*" },
      heading: { group: "block", content: "inline*", attrs: { level: { default: 1 } } },
      list: { group: "block", content: "item+" },
      item: { content: "block+" },
      divider: { group: "block" },
      mention: { group: "inline", inline: true, attrs: { id: {}, label: { default: null } } },
      text: { group: "inline" },
    },
    marks: {
      bold: {},
      link: { attrs: { href: {}, title: { default: null } } },
      comment: { attrs: { id: {} }, excludes: "" },
    },
  });
  const content: RichText = {
    type: "doc",
    content: [
      { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Hello" }] },
      {
        type: "paragraph",
        content: [
          { type: "text", text: "A " },
          { type: "text", text: "bold", marks: [{ type: "bold" }] },
          {
            type: "text",
            text: " link",
            marks: [
              { type: "link", attrs: { href: "https://a.example" } },
              { type: "comment", attrs: { id: "c1" } },
              { type: "comment", attrs: { id: "c2" } },
            ],
          },
          { type: "mention", attrs: { id: "ada" } },
          { type: "text", text: " end" },
        ],
      },
      { type: "divider" },
      { type: "list", content: [{ type: "item", content: [paragraph("One"), paragraph("Two")] }] },
    ],
  };
  const known = (given: unknown) => schema.nodeFromJSON(given).toJSON() as unknown;

  it("is what the editor reads and writes", () => {
    const mine = new Y.Doc();
    writeRichText(mine, content);
    const seen = yXmlFragmentToProsemirrorJSON(mine.getXmlFragment(FIELD));
    expect(known(seen)).toEqual(known(content));
    const theirs = prosemirrorJSONToYDoc(schema, content, FIELD);
    expect(known(richTextOf(theirs))).toEqual(known(content));
    expect(wordsOf(richTextOf(theirs))).toBe("Hello\nA bold link end\nOne\nTwo");
  });

  it("changes nothing when it already says that", () => {
    const doc = prosemirrorJSONToYDoc(schema, content, FIELD);
    let updates = 0;
    doc.on("update", () => {
      updates += 1;
    });
    writeRichText(doc, richTextOf(doc));
    expect(updates).toBe(0);
  });
});
