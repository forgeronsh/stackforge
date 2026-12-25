import { expect, it } from "vitest";
import { z } from "zod";

import { action, app, one, query, table } from "../index.ts";
import { testApp } from "../testing.ts";

const id = z.string();
const visits = table("visits", {
  row: z.object({ id, personId: id, guides: z.array(id), note: z.string() }),
  people: { personId: "about", guides: "mention" },
  retain: { days: 30 },
  trash: { days: 10 },
  history: { days: 5 },
});
const photos = table("photos", {
  row: z.object({ id, visitId: id }),
  relations: { visit: one("visits", { by: "visitId", onDelete: "cascade" }) },
});
const erase = action(
  {
    name: "visits.erase",
    description: "Erases a visit.",
    access: "write",
    input: z.object({ id }),
    output: z.void(),
  },
  async (input, { visits: rows }) => rows.erase(input.id),
);
const edit = action(
  {
    name: "visits.edit",
    description: "Changes a note.",
    access: "write",
    input: z.object({ id, note: z.string() }),
    output: z.void(),
  },
  async (input, { visits: rows }) => void (await rows.patch(input.id, { note: input.note })),
);
const past = query(
  {
    name: "visits.past",
    description: "The rows the history speaks of.",
    access: "read",
    input: z.object({}),
    output: z.array(z.string()),
  },
  async (_, { db }) =>
    (await (db as any).selectFrom("_sf_history").selectAll().execute()).map((e: any) => e.row),
);
const definition = app({
  id: "test.visits",
  name: "V",
  description: "V.",
  permissions: {},
} as never);

async function open() {
  const t = testApp({
    app: definition,
    definitions: [visits, photos, erase, edit, past],
    now: "2027-01-01T00:00:00Z",
  });
  await t.nightly();
  const visit = (name: string, personId: string, guides: string[] = []) =>
    t.seed(visits, { id: name, personId, guides, note: "first" });
  const ids = async (of: string) => (await t.rows(of)).map((r) => r["id"]).join(" ");
  const nights = async (days: number) => {
    t.clock.jump(`${days} days`);
    await t.nightly();
  };
  return { t, visit, ids, nights };
}

it("erases nothing a hold covers, and goes on once it ends", async () => {
  const { t, visit, ids, nights } = await open();
  for (const name of ["a", "b"]) await visit(name, `per_${name}`);
  await t.seed(photos, { id: "p", visitId: "a" });
  await t.as({ id: "ann", levels: ["write"] }).run(edit, { id: "a", note: "second" });
  const release = t.hold({ table: visits, id: "a" });
  await expect(
    t.as({ id: "ann", levels: ["write"] }).run(erase, { id: "a" }),
  ).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringContaining("held") });
  await nights(40);
  expect(await ids("visits")).toBe("a");
  expect(await ids("photos")).toBe("p");
  expect(await t.people.erase("per_a")).toMatchObject({ deleted: {}, kept: { visits: ["a"] } });

  release();
  // Its history waited aside: it is there again, and goes with the row.
  expect(await t.run(past, {})).toContain("a");
  await t.nightly();
  expect(await ids("visits")).toBe("");
  expect(await t.run(past, {})).toEqual([]);
});

it("holds every row that names a person, not those they wrote", async () => {
  const { t, visit, ids, nights } = await open();
  await visit("about", "per_ann");
  await visit("named", "per_bob", ["per_zoe", "per_ann"]);
  await visit("other", "per_annabel");
  const release = t.hold({ person: "per_ann" });
  await nights(40);
  expect(await ids("visits")).toBe("about named");
  release();
  await t.nightly();
  expect(await ids("visits")).toBe("");
  expect(() => t.hold({ table: "visits", id: "none" })).toThrow("no row `none`");
});
