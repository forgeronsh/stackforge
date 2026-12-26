import { describe, expect, it } from "vitest";
import { z } from "zod";

import { action, app, bridge, job, many, one, query, table } from "../index.ts";
import { testApp } from "../testing.ts";

/* A small HR app: people read the names, a manager their team's pay, HR everything. */
const employees = table(
  "employees",
  {
    row: z.object({
      id: z.string(),
      name: z.string(),
      personId: z.string(),
      teamId: z.string(),
      managerId: z.string().nullable(),
      salary: z.number().nullable(),
      note: z.string().nullable(),
    }),
    relations: {
      team: one("teams", { by: "teamId" }),
      manager: one("employees", { by: "managerId" }),
      leaves: many("leaves", { by: "employeeId" }),
    },
    trash: { days: 30 },
    history: true,
  },
  {
    read: ({ person }) => person.has("hr") || { team: { secret: false } },
    write: ({ person }) => person.has("hr") || { manager: { personId: person.id } },
    delete: ({ person }) => person.has("hr"),
    fields: {
      salary: {
        read: ({ person }) =>
          person.has("hr") || {
            OR: [{ personId: person.id }, { manager: { personId: person.id } }],
          },
        write: ({ person }) => person.has("hr"),
      },
      note: { read: ({ person }) => person.has("hr") || { manager: { personId: person.id } } },
    },
  },
);
const teams = table(
  "teams",
  {
    row: z.object({ id: z.string(), name: z.string(), secret: z.boolean() }),
    relations: { employees: many("employees", { by: "teamId" }) },
    search: { name: 1 },
  },
  { read: ({ person }) => person.has("hr") || { secret: false }, write: () => false },
);
const leaves = table(
  "leaves",
  {
    row: z.object({ id: z.string(), employeeId: z.string(), kind: z.string() }),
    relations: { employee: one("employees", { by: "employeeId", onDelete: "cascade" }) },
  },
  {
    read: ({ person }) =>
      person.has("hr") || {
        OR: [
          { createdBy: person.id },
          { employee: { personId: person.id } },
          { employee: { manager: { personId: person.id } } },
        ],
      },
    insert: ({ person }) => ({ employee: { personId: person.id } }),
    write: ({ person }) => ({ employee: { manager: { personId: person.id } } }),
  },
);

const hr = app({
  id: "test.hr",
  name: "HR",
  description: "People.",
  permissions: { "jobs.background": { level: "normal", why: "Counts people at night." } },
  access: { levels: { hr: { label: "HR", description: "All." } } },
} as never);
const bodies: ((ctx: any) => unknown)[] = [];
const code = (kind: any, access: string) =>
  kind(
    {
      name: `run.${access}`,
      description: "Runs.",
      access,
      input: z.object({ body: z.int() }),
      output: z.any(),
    },
    async ({ body }: { body: number }, ctx: unknown) => bodies[body]!(ctx),
  );
const reads = code(query, "read");
const writes = code(action, "write");

async function open() {
  const t = testApp({ app: hr, definitions: [employees, teams, leaves, reads, writes] });
  await t.seed(teams, { id: "shop", name: "Shop", secret: false });
  await t.seed(teams, { id: "deal", name: "Deal room", secret: true });
  const one = { teamId: "shop", managerId: null, note: "n" };
  await t.seed(employees, { ...one, id: "ana", name: "Ana", personId: "p_ana", salary: 90 });
  await t.seed(employees, {
    ...{ ...one, id: "bob", name: "Bob", personId: "p_bob", salary: 50, managerId: "ana" },
  });
  await t.seed(employees, {
    ...{ ...one, id: "cat", name: "Cat", personId: "p_cat", salary: 70 },
    teamId: "deal",
  });
  await t.seed(leaves, { id: "l1", employeeId: "bob", kind: "sick" });
  await t.seed(leaves, { id: "l2", employeeId: "cat", kind: "paid" });
  const as = (id: string, levels = ["read", "write"]) => {
    const who = t.as({ id, levels });
    const run = (definition: any) => (body: (ctx: any) => any) =>
      who.run(definition, { body: bodies.push(body) - 1 } as never) as Promise<any>;
    return { read: run(reads), write: run(writes) };
  };
  return {
    t,
    ana: as("p_ana"),
    bob: as("p_bob"),
    hr: as("p_hr", ["read", "write", "hr"]),
  };
}
const forbidden = { code: "FORBIDDEN" };
const missing = { code: "NOT_FOUND" };

describe("reading", () => {
  it("gives the rows and the fields of the person, whatever the code asks", async () => {
    const { ana, bob, hr } = await open();
    const all = (ctx: any) => ctx.employees.list({ orderBy: { name: "asc" } });
    const seen = (rows: any[]) => rows.map((r) => [r.id, r.salary, r.note]);
    expect(seen(await bob.read(all))).toEqual([
      ["ana", null, null],
      ["bob", 50, null],
    ]);
    expect(seen(await ana.read(all))).toEqual([
      ["ana", 90, null],
      ["bob", 50, "n"],
    ]);
    expect(seen(await hr.read(all))).toHaveLength(3);
    await expect(bob.read((ctx) => ctx.employees.get("cat"))).rejects.toMatchObject(missing);
    expect(await bob.read(async (ctx) => (await ctx.employees.find("cat")) === null)).toBe(true);
  });

  it("tells nothing by a count, a filter, a sort, a sum, a page or a search", async () => {
    const { bob } = await open();
    const [count, rich, sorted, sum, page, found, hidden] = await bob.read(async (ctx) => [
      await ctx.employees.count(),
      await ctx.employees.list({ where: { salary: { gt: 60 } } }),
      await ctx.employees.page({ orderBy: { salary: "desc" }, limit: 1 }),
      await ctx.employees.aggregate({ sum: ["salary"], max: ["salary"] }),
      await ctx.employees.page({ limit: 5 }),
      await ctx.teams.search("deal"),
      await ctx.employees.list({ where: { NOT: { name: "Ana" } } }),
    ]);
    expect(count).toBe(2);
    expect(rich).toEqual([]);
    expect(sorted.rows[0].id).toBe("bob");
    expect(sum).toEqual([{ sum: { salary: 50 }, max: { salary: 50 } }]);
    expect(page).toMatchObject({ rows: [{ id: "ana" }, { id: "bob" }], next: null });
    expect(found).toEqual([]);
    expect(hidden.map((r: any) => r.id)).toEqual(["bob"]);
  });

  it("holds in relations, loaded or filtered on", async () => {
    const { ana, bob, hr } = await open();
    const loaded = (ctx: any) =>
      ctx.teams.list({ with: { employees: { with: { manager: true, leaves: true } } } });
    const [shop] = await bob.read(loaded);
    expect(shop.employees).toMatchObject([
      { id: "ana", salary: null, leaves: [] },
      { id: "bob", salary: 50, manager: { id: "ana", salary: null }, leaves: [{ id: "l1" }] },
    ]);
    expect(await hr.read(loaded)).toHaveLength(2);
    const [byPay, byLeave] = await bob.read(async (ctx) => [
      await ctx.teams.list({ where: { employees: { some: { salary: { gt: 60 } } } } }),
      await ctx.employees.list({ where: { leaves: { some: { kind: "paid" } } } }),
    ]);
    expect([byPay, byLeave]).toEqual([[], []]);
    expect(await ana.read((ctx) => ctx.leaves.list({ with: { employee: true } }))).toMatchObject([
      { id: "l1", employee: { id: "bob", salary: 50 } },
    ]);
  });

  it("keeps raw SQL away from a table with rights", async () => {
    const { hr } = await open();
    await expect(
      hr.read((ctx) => ctx.db.selectFrom("employees").selectAll().execute()),
    ).rejects.toMatchObject(forbidden);
    await expect(
      hr.read((ctx) => ctx.db.selectFrom("_sf_history").selectAll().execute()),
    ).rejects.toMatchObject(forbidden);
    // The host keeps the text of a search in tables of its own.
    await expect(
      hr.read((ctx) => ctx.db.selectFrom("_sf_search_employees$").selectAll().execute()),
    ).rejects.toMatchObject(forbidden);
  });

  it("writes the values of a rule safely in the statement", async () => {
    const { t } = await open();
    const odd = t.as({ id: `x' OR '1'='1 ? "`, levels: ["read"] });
    const body = bodies.push((ctx) => ctx.leaves.list()) - 1;
    expect(await odd.run(reads, { body } as never)).toEqual([]);
  });
});

describe("writing", () => {
  it("changes the rows of the person only", async () => {
    const { t, ana, bob } = await open();
    await expect(
      bob.write((ctx) => ctx.employees.patch("ana", { name: "X" })),
    ).rejects.toMatchObject(forbidden);
    await expect(
      ana.write((ctx) => ctx.employees.patch("cat", { name: "X" })),
    ).rejects.toMatchObject(missing);
    await ana.write((ctx) => ctx.employees.patch("bob", { name: "Bobby" }));
    await expect(
      ana.write((ctx) => ctx.employees.patch("bob", { salary: 99 })),
    ).rejects.toMatchObject(forbidden);
    await expect(
      ana.write((ctx) =>
        ctx.employees.updateMany({ where: { teamId: "shop" }, set: { name: "X" } }),
      ),
    ).rejects.toMatchObject(forbidden);
    expect((await t.rows(employees)).map((r) => [r["name"], r["salary"]])).toEqual([
      ["Ana", 90],
      ["Bobby", 50],
      ["Cat", 70],
    ]);
  });

  it("refuses a change that takes the row out of their hands, and forgets it", async () => {
    const { t, ana } = await open();
    const caught = await ana.write(async (ctx) => {
      const codes: string[] = [];
      const no = (e: { code: string }) => void codes.push(e.code);
      await ctx.employees.patch("bob", { managerId: null }).catch(no);
      await ctx.employees.updateMany({ where: { id: "bob" }, set: { managerId: null } }).catch(no);
      await ctx.employees.patch("bob", { note: "kept" });
      return codes;
    });
    expect(caught).toEqual(["FORBIDDEN", "FORBIDDEN"]);
    expect((await t.rows(employees)).find((r) => r["id"] === "bob")).toMatchObject({
      managerId: "ana",
      note: "kept",
    });
  });

  it("keeps a field that the person did not see when they save the whole row", async () => {
    const { t, ana, hr } = await open();
    await hr.write((ctx) => ctx.employees.patch("bob", { managerId: "ana" }));
    // Ana reads Bob's pay but may not change it.
    await ana.write(async (ctx) => {
      const bob = await ctx.employees.get("bob");
      await ctx.employees.save({ ...bob, name: "B." });
      await ctx.employees.update({ ...bob, name: "B" });
    });
    await expect(
      ana.write(async (ctx) =>
        ctx.employees.update({ ...(await ctx.employees.get("bob")), salary: null }),
      ),
    ).rejects.toMatchObject(forbidden);
    expect((await t.rows(employees)).find((r) => r["id"] === "bob")).toMatchObject({
      name: "B",
      salary: 50,
    });
  });

  it("holds a new row to `insert`, and its guarded fields to their rule", async () => {
    const { t, ana, bob, hr } = await open();
    const leave = (id: string, employeeId: string) => ({ id, employeeId, kind: "paid" });
    await bob.write((ctx) => ctx.leaves.insert(leave("l3", "bob")));
    await expect(
      bob.write((ctx) => ctx.leaves.insertMany([leave("l4", "bob"), leave("l5", "ana")])),
    ).rejects.toMatchObject(forbidden);
    await expect(bob.write((ctx) => ctx.leaves.save(leave("l2", "bob")))).rejects.toMatchObject(
      forbidden,
    );
    const hire = {
      ...{ id: "dan", name: "Dan", personId: "p_dan", teamId: "shop", managerId: "ana" },
      ...{ salary: 40, note: null },
    };
    await expect(ana.write((ctx) => ctx.employees.insert(hire))).rejects.toMatchObject(forbidden);
    await ana.write((ctx) => ctx.employees.insert({ ...hire, salary: null }));
    await hr.write((ctx) => ctx.employees.patch("dan", { salary: 40 }));
    expect((await t.rows(leaves)).map((r) => r["id"])).toEqual(["l1", "l2", "l3"]);
  });

  it("deletes, restores and empties the trash by `delete`", async () => {
    const { t, ana, bob, hr } = await open();
    await expect(ana.write((ctx) => ctx.employees.delete("bob"))).rejects.toMatchObject(forbidden);
    await expect(
      ana.write((ctx) => ctx.employees.deleteMany({ where: { id: "bob" } })),
    ).rejects.toMatchObject(forbidden);
    await ana.write((ctx) => ctx.employees.delete("cat"));
    expect(await t.rows(employees)).toHaveLength(3);
    await hr.write((ctx) => ctx.employees.delete("bob"));
    await expect(ana.write((ctx) => ctx.employees.restore("bob"))).rejects.toMatchObject(forbidden);
    expect(await bob.write((ctx) => ctx.employees.emptyTrash())).toBe(0);
    await hr.write((ctx) => ctx.employees.restore("bob"));
    expect(await t.rows(employees)).toHaveLength(3);
  });

  it("shows and puts back the past within the same rights", async () => {
    const { ana, bob, hr } = await open();
    await hr.write((ctx) => ctx.employees.patch("bob", { salary: 55, name: "Bo" }));
    const past = (id: string) => (ctx: any) => ctx.employees.history(id);
    expect((await bob.read(past("bob")))[0].changes).toEqual({
      name: ["Bob", "Bo"],
      salary: [50, 55],
    });
    await hr.write((ctx) => ctx.employees.patch("ana", { salary: 95, name: "An" }));
    expect((await bob.read(past("ana")))[0].changes).toEqual({ name: ["Ana", "An"] });
    await expect(bob.read(past("cat"))).rejects.toMatchObject(missing);
    const [, first] = await hr.read(past("bob"));
    await expect(
      ana.write((ctx) => ctx.employees.revert("bob", { to: first.id })),
    ).rejects.toMatchObject(forbidden);
    expect(await hr.write((ctx) => ctx.employees.revert("bob", { to: first.id }))).toMatchObject({
      name: "Bob",
      salary: 50,
    });
  });
});

it("tells a page what the person may do", async () => {
  const { ana } = await open();
  expect(await ana.read((ctx) => ctx.employees.rights(["ana", "bob", "cat"]))).toEqual({
    ana: {
      ...{ write: false, delete: false },
      fields: { salary: { read: true, write: false }, note: { read: false, write: false } },
    },
    bob: {
      ...{ write: true, delete: false },
      fields: { salary: { read: true, write: false }, note: { read: true, write: true } },
    },
  });
});

it("refuses at the start a field that cannot be hidden", () => {
  const row = z.object({ id: z.string(), pay: z.number(), memo: z.string().nullable() });
  const everyone = { read: () => true };
  expect(() => table("a", { row }, { ...everyone, fields: { pay: {} } })).toThrow(/nullable/);
  expect(() =>
    table("a", { row, search: { memo: 1 } }, { ...everyone, fields: { memo: {} } }),
  ).toThrow(/search/);
  expect(() => table("a", { row }, { ...everyone, fields: { gone: {} } as never })).toThrow(
    /does not have it/,
  );
});

describe("an app with nobody behind it", () => {
  it("is held by the rights, as a person is; a job is not", async () => {
    const counted: number[] = [];
    const count = job(
      { name: "count", cron: "0 2 * * *", timezone: "UTC" },
      async (_, ctx: any) => {
        counted.push((await ctx.employees.list({})).length);
      },
    );
    const open = bridge({
      major: 1,
      provides: {
        read: { action: "run.read", version: "1.0.0", unattended: true },
        write: { action: "run.write", version: "1.0.0", unattended: true },
      },
    });
    const t = testApp({
      app: hr,
      definitions: [employees, teams, leaves, reads, writes, count, open],
    });
    await t.seed(teams, { id: "shop", name: "Shop", secret: false });
    await t.seed(teams, { id: "deal", name: "Deal room", secret: true });
    const one = { personId: "p", managerId: null, salary: 1, note: "n" };
    await t.seed(employees, { ...one, id: "ana", name: "Ana", teamId: "shop" });
    await t.seed(employees, { ...one, id: "cat", name: "Cat", teamId: "deal" });

    const caller = t.as({ app: "forgeron.crm" });
    const run = (definition: any, body: (ctx: any) => any) =>
      caller.run(definition, { body: bodies.push(body) - 1 } as never) as Promise<any>;
    const seen = await run(reads, (ctx) => ctx.employees.list({}));
    expect(seen.map((r: any) => [r.id, r.salary])).toEqual([["ana", null]]);
    await expect(
      run(writes, async (ctx) =>
        ctx.employees.update({ ...(await ctx.employees.get("ana")), name: "Eve" }),
      ),
    ).rejects.toMatchObject(forbidden);

    await t.runJob(count);
    expect(counted).toEqual([2]);
  });
});
