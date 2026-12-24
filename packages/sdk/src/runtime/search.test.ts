import { describe, expect, it } from "vitest";
import { z } from "zod";

import { action, app, query, table } from "../index.ts";
import { testApp } from "../testing.ts";
import { excerptOf } from "./excerpt.ts";

const Note = z.object({ id: z.string(), title: z.string(), body: z.string().nullable() });
const notes = table("notes", {
  description: "Notes.",
  row: Note,
  search: { title: 5, body: 1 },
});
const kept = table("kept", {
  description: "Notes with a trash.",
  row: Note,
  search: { title: 1 },
  trash: { days: 30 },
});
const plain = table("plain", { description: "Not searched.", row: Note });
const definition = app({ id: "test.notes", name: "Notes", description: "Notes." } as never);

const bodies: ((ctx: any) => unknown)[] = [];
const code = (kind: any, access: string) =>
  kind(
    {
      name: `notes.${access}`,
      description: "Runs.",
      access,
      input: z.object({ body: z.int() }),
      output: z.any(),
    },
    async ({ body }: { body: number }, ctx: any) => bodies[body]!(ctx),
  );
const reads = code(query, "read");
const writes = code(action, "write");

const mount = () => {
  const mounted = testApp({ app: definition, definitions: [notes, plain, kept, reads, writes] });
  const go = (kind: any) => (body: (ctx: any) => unknown) =>
    mounted.run(kind, { body: bodies.push(body) - 1 } as never) as Promise<any>;
  return { read: go(reads), write: go(writes) };
};

describe("search", () => {
  it("gives the rows, where they answer, and whether a mistake was allowed", async () => {
    const { read, write } = mount();
    await write((ctx) =>
      ctx.notes.insertMany([
        { id: "a", title: "Réunion de rentrée", body: null },
        { id: "b", title: "Budget", body: `${"Rien ici. ".repeat(20)}La réunion a lieu lundi.` },
      ]),
    );
    const found = await read((ctx) => ctx.notes.search("reunoin"));
    expect(found.map((f: any) => [f.row.id, f.approximate])).toEqual([
      ["a", true],
      ["b", true],
    ]);
    expect(found[0].excerpt).toBe("Réunion de rentrée");
    expect(found[1].excerpt).toMatch(/^….*réunion a lieu lundi\.$/);
    expect(await read((ctx) => ctx.notes.search("reunoin", { typos: false }))).toEqual([]);
    const one = await read((ctx) => ctx.notes.search("réunion", { where: { id: { ne: "a" } } }));
    expect(one.map((f: any) => f.row.id)).toEqual(["b"]);
  });

  it("leaves the trash out", async () => {
    const { read, write } = mount();
    await write(async (ctx) => {
      await ctx.kept.insertMany([
        { id: "a", title: "Budget 2026", body: null },
        { id: "b", title: "Budget 2027", body: null },
      ]);
      await ctx.kept.delete("a");
    });
    const found = await read((ctx) => ctx.kept.search("budget", { where: { body: null } }));
    expect(found.map((f: any) => f.row.id)).toEqual(["b"]);
  });

  it("an action finds what it just wrote", async () => {
    const { write } = mount();
    const found = await write(async (ctx) => {
      await ctx.notes.insert({ id: "a", title: "Trottinette", body: null });
      return ctx.notes.search("trotinette");
    });
    expect(found).toMatchObject([{ row: { id: "a" }, approximate: true }]);
  });

  it("a table without search, a wrong field or a wrong limit are refused", async () => {
    const { read } = mount();
    await expect(read((ctx) => ctx.plain.search("a"))).rejects.toThrow(/has no search/);
    await expect(read((ctx) => ctx.notes.search("a", { limit: 101 }))).rejects.toThrow(/1 to 100/);
    expect(() => table("x", { row: Note, search: { nope: 1 } as never })).toThrow(/nope/);
  });

  it("cuts an excerpt at words, around the first one found", () => {
    const text = `${"avant ".repeat(30)}Œuvre ${"après ".repeat(40)}`;
    const cut = excerptOf(["Titre", text], ["oeuvre"]);
    expect(cut).toMatch(/^…(avant )+Œuvre (après )+après…$/);
    expect(excerptOf(["Titre", text], ["absent"])).toBe("Titre");
    expect(excerptOf(["Développement"], ["develop*"])).toBe("Développement");
  });
});
