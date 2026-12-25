/** A text that several people edit, on Forgeron Cloud's hosts, in workerd. */
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { bundle, entryOf, root } from "../test/bundle.ts";
import { startWorkerd, type Workerd } from "./testing.ts";

const APP = `
import { action, app, document, query, table, z } from ${JSON.stringify(join(root, "packages/sdk/src/index.ts"))};
export const wiki = app({ id: "local.wiki", name: "Wiki", modules: ["pages"] });
export const pages = table("pages", { row: z.object({ id: z.string(), text: z.string() }) });
export const body = document(
  { name: "pages.body", description: "The text.", access: "read", write: "write", table: "pages" },
  { saved: async ({ id }, ctx) => { await ctx.pages.patch(id, { text: await body.text(ctx, id) }); } },
);
export const add = action(
  { name: "pages.add", description: "Adds a page.", access: "write", input: z.object({ id: z.string() }) },
  async ({ id }, { pages }) => { await pages.insert({ id, text: "" }); },
);
export const write = action(
  { name: "pages.write", description: "Writes a page.", access: "write", input: z.object({ id: z.string(), lines: z.array(z.string()) }) },
  ({ id, lines }, ctx) => body.write(ctx, id, {
    type: "doc", content: lines.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })),
  }),
);
export const read = query(
  { name: "pages.read", description: "Reads a page.", access: "read", input: z.object({ id: z.string() }), output: z.any() },
  async ({ id }, ctx) => ({ now: await body.text(ctx, id), kept: (await ctx.pages.get(id)).text }),
);
`;

const MIGRATION = `CREATE TABLE "pages" ("id" TEXT PRIMARY KEY NOT NULL, "text" TEXT NOT NULL,
  "createdAt" TEXT NOT NULL, "updatedAt" TEXT NOT NULL, "createdBy" TEXT);`;

let worker: Workerd;
const run = async (name: string, input: unknown) => {
  const reply = await worker.fetch(`/api/${name}`, { method: "POST", body: JSON.stringify(input) });
  const { result, error } = (await reply.json()) as { result?: any; error?: unknown };
  expect(error).toBeUndefined();
  return result;
};
const open = (now: string) =>
  worker.fetch("/__test/open", {
    method: "POST",
    body: JSON.stringify({
      recording: "host-api/1",
      name: "wiki",
      description: "an app with a document",
      now,
      app: { id: "local.wiki", version: "0.1.0" },
      resources: [
        { kind: "database", name: "main", migrations: [MIGRATION] },
        { kind: "queue", name: "main" },
        { kind: "realtime", name: "pages-body" },
      ],
    }),
  });

beforeAll(async () => {
  worker = await startWorkerd({
    entry: fileURLToPath(new URL("../test/app-worker.ts", import.meta.url).href),
    durableObjects: {
      SF_APP_HOST: "AppHostObject",
      SF_DATABASE: "DatabaseObject",
      SF_ORG_HOST: "OrgHostObject",
    },
    text: { APP: await bundle({ "sf-entry": entryOf(["sf-app"]), "sf-app": APP }) },
    loaders: ["LOADER"],
  });
  await open("2027-01-10T06:00:00Z");
}, 60_000);

afterAll(async () => {
  await worker?.dispose();
});

/**
 * What someone who opened an empty document adds to it, in the format of Yjs: client `client`
 * puts one paragraph, whose text is `text` (short ASCII).
 */
function typed(client: number, text: string): string {
  const [name, field] = ["paragraph", "default"];
  const letters = (s: string) => [s.length, ...Buffer.from(s)];
  return Buffer.from([
    // One client, three structs from clock 0: the paragraph, its text node, the letters.
    ...[1, 3, client, 0],
    ...[7, 1, ...letters(field), 3, ...letters(name)],
    ...[7, 0, client, 0, 6],
    ...[4, 0, client, 1, ...letters(text)],
    0,
  ]).toString("base64");
}

describe("a document in workerd", () => {
  it("keeps what twenty people write at the same time", async () => {
    await run("pages.add", { id: "p1" });
    const people = Array.from({ length: 20 }, (_, i) => i + 1);
    await Promise.all(
      people.map((i) =>
        run("pages.body", { do: "edit", id: "p1", update: typed(i, `person ${i}`) }),
      ),
    );
    const { now, kept } = await run("pages.read", { id: "p1" });
    expect(now.split("\n").toSorted()).toEqual(people.map((i) => `person ${i}`).toSorted());
    expect(kept).toBe("");
    // `saved` runs once the ten seconds are over, one time for all of them.
    await open("2027-01-10T06:00:20Z");
    expect(await (await worker.fetch("/__test/wake")).json()).toMatchObject({ runs: 1 });
    expect((await run("pages.read", { id: "p1" })).kept).toBe(now);
  }, 30_000);

  it("takes a text longer than a value of the database", async () => {
    await run("pages.add", { id: "p2" });
    const lines = Array.from({ length: 5 }, (_, i) => String(i).repeat(700_000));
    for (let n = 1; n <= lines.length; n += 1)
      await run("pages.write", { id: "p2", lines: lines.slice(0, n) });
    expect((await run("pages.read", { id: "p2" })).now).toBe(lines.join("\n"));
    const opened = await run("pages.body", { do: "open", id: "p2" });
    expect(opened).toMatchObject({ write: true, key: "0.p2" });
  }, 30_000);
});
