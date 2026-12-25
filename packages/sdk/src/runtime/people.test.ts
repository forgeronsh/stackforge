import { expect, test } from "vitest";
import { z } from "zod";

import { action, app, one, table } from "../index.ts";
import { testApp } from "../testing.ts";

const id = z.string();
const staff = table("staff", {
  row: z.object({ id, personId: id, managerId: id.nullable(), salary: z.int() }),
  people: { personId: "about", managerId: "mention" },
  history: true,
  trash: { days: 30 },
});
const leaves = table("leaves", {
  row: z.object({ id, fileId: id, reason: z.string() }),
  relations: { file: one("staff", { by: "fileId", onDelete: "cascade" }) },
});
const payslips = table("payslips", {
  row: z.object({ id, fileId: id }),
  relations: { file: one("staff", { by: "fileId" }) },
});
const teams = table("teams", {
  row: z.object({ id, leadId: id.nullable(), memberIds: z.array(id), note: z.string() }),
  people: { leadId: "mention", memberIds: "mention" },
  history: true,
});

const bodies: ((ctx: any) => unknown)[] = [];
const code = action(
  {
    name: "run",
    description: "Runs.",
    access: "write",
    input: z.object({ body: z.int() }),
    output: z.any(),
  },
  async ({ body }, ctx) => bodies[body]!(ctx),
);

/** Ada has a file, one more in the trash, and is in a team; Bob has a file that names her. */
async function office() {
  const it = testApp({
    app: app({ id: "test.people", name: "People", permissions: {} } as never),
    definitions: [staff, leaves, payslips, teams, code],
  });
  const as = (who: string) => (body: (ctx: any) => unknown) =>
    it
      .as({ id: who, levels: ["write"] })
      .run(code, { body: bodies.push(body) - 1 }) as Promise<any>;
  await as("per_ada")(async ({ staff, leaves, teams }) => {
    await staff.insert({ id: "f1", personId: "per_ada", managerId: null, salary: 1 });
    await staff.insert({ id: "f2", personId: "per_ada", managerId: "per_bob", salary: 2 });
    await staff.insert({ id: "f3", personId: "per_bob", managerId: "per_ada", salary: 3 });
    await leaves.insert({ id: "l1", fileId: "f1", reason: "Ill" });
    const note = "Ada leads per_ada";
    await teams.insert({ id: "t1", leadId: "per_ada", memberIds: ["per_ada", "per_adam"], note });
  });
  const run = as("per_bob");
  await run(({ staff }) => staff.delete("f2"));
  await run(({ teams }) => teams.patch("t1", { leadId: null }));
  const all = (name: string) => run(({ db }) => db.selectFrom(name).selectAll().execute());
  return { it, run, all };
}

test("a person gets the rows about them, and learns which ones name them", async () => {
  const { it } = await office();
  const copy = await it.people.export("per_ada");
  expect(copy.about).toMatchObject({ staff: [{ id: "f1", salary: 1 }, { id: "f2" }] });
  expect(copy.mentions).toEqual({ staff: ["f3"], leaves: ["l1"], teams: ["t1"] });
});

test("the plan says what the erasure does, and changes nothing", async () => {
  const { it, all } = await office();
  const before = [await all("staff"), await all("teams"), await all("_sf_history")];
  const plan = await it.people.plan("per_ada");
  expect(plan).toEqual({
    deleted: { staff: 2, leaves: 1 },
    replaced: { staff: 1, teams: 1 },
    kept: {},
  });
  expect([await all("staff"), await all("teams"), await all("_sf_history")]).toEqual(before);
  expect(await it.people.erase("per_ada")).toEqual(plan);
  expect(await it.people.erase("per_ada")).toEqual({ deleted: {}, replaced: {}, kept: {} });
});

test("a person erased is nowhere, in the rows or their history", async () => {
  const { it, run, all } = await office();
  await it.people.erase("per_ada");
  expect(await it.rows(staff)).toMatchObject([{ id: "f3", managerId: "per_former" }]);
  const [team] = await it.rows(teams);
  // A name typed in a text is not the framework's to find.
  expect(team).toMatchObject({ memberIds: ["per_former", "per_adam"], note: "Ada leads per_ada" });
  const past = await run(({ teams }) => teams.history("t1"));
  expect(past).toMatchObject([
    { by: "per_bob", changes: { leadId: ["per_former", null] } },
    { by: "per_former", kind: "insert" },
  ]);
  for (const name of ["staff", "leaves", "_sf_history"])
    expect(JSON.stringify(await all(name))).not.toContain('per_ada"');
  // The history goes on.
  await run(({ teams }) => teams.patch("t1", { note: "" }));
  expect(await run(({ teams }) => teams.history("t1"))).toHaveLength(3);
  expect(await all("_sf_erased")).toContainEqual(
    expect.objectContaining({ table: "teams/memberIds", row: "per_ada" }),
  );
});

test("what another row still needs stays, and the report names it", async () => {
  const { it, run } = await office();
  await run(({ payslips }) => payslips.insert({ id: "p1", fileId: "f1" }));
  const report = { deleted: { staff: 1 }, kept: { staff: ["f1"] } };
  expect(await it.people.plan("per_ada")).toMatchObject(report);
  expect(await it.people.erase("per_ada")).toMatchObject(report);
  expect(await it.rows(staff)).toMatchObject([{ id: "f1", personId: "per_ada" }, { id: "f3" }]);
});

test("a mark names a field of the row, and never a mention in what is unique", () => {
  const make = (people: object, unique: string[][] = []) =>
    table("x", { row: z.object({ id, who: id }), people, unique } as never);
  expect(() => make({ whom: "about" })).toThrow("which it does not have");
  expect(() => make({ who: "mention" }, [["who"]])).toThrow("is `about` that person");
  expect(() => make({ who: "about" }, [["who"]])).not.toThrow();
});
