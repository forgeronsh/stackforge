import { expect, test } from "vitest";
import { z } from "zod";

import { action, app, one, table } from "../index.ts";
import { testApp } from "../testing.ts";
import { keptSince } from "./guests.ts";

const id = z.string();
const orders = table("orders", {
  row: z.object({ id, who: id, title: z.string(), paid: z.boolean() }),
  outside: { guests: { own: "who" } },
  history: true,
  trash: { days: 30 },
});
const lines = table("lines", {
  row: z.object({ id, orderId: id, what: z.string() }),
  relations: { order: one("orders", { by: "orderId", onDelete: "cascade" }) },
  history: true,
});
const invoices = table("invoices", {
  row: z.object({ id, orderId: id }),
  relations: { order: one("orders", { by: "orderId" }) },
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

/** Bob has an order with a line and one in the trash; Eve has an order. */
async function shop() {
  const it = testApp({
    app: app({
      id: "test.shop",
      name: "Shop",
      guests: { signUp: "invited", keep: "12 months" },
      permissions: { "guests.sign-in": { level: "sensitive", why: "Orders." } },
    } as never),
    definitions: [orders, lines, invoices, code],
  });
  const run = (body: (ctx: any) => unknown) =>
    it.run(code, { body: bodies.push(body) - 1 }) as Promise<any>;
  const [bob, eve] = await run(async ({ guests, orders, lines }) => {
    const { id: bob } = await guests.invite({ email: "bob@example.com" });
    const { id: eve } = await guests.invite({ email: "eve@example.com" });
    await orders.insert({ id: "o1", who: bob, title: "A lamp", paid: true });
    await orders.insert({ id: "o2", who: bob, title: "A desk", paid: false });
    await orders.insert({ id: "o3", who: eve, title: "A chair", paid: true });
    await lines.insert({ id: "l1", orderId: "o1", what: "Shade" });
    return [bob, eve];
  });
  await run(({ orders }) => orders.delete("o2"));
  const past = (table: string, row: string) =>
    run(({ db }) =>
      db
        .selectFrom("_sf_history")
        .selectAll()
        .where("table", "=", table)
        .where("row", "=", row)
        .execute(),
    );
  return { it, run, bob, eve, past };
}

test("a guest gets a copy of what the app holds about them", async () => {
  const { run, bob } = await shop();
  const copy = await run(({ guests }) => guests.export(bob));
  expect(copy.guest).toMatchObject({ id: bob, email: "bob@example.com" });
  expect(copy.rows).toMatchObject({
    orders: [
      { id: "o1", title: "A lamp", paid: true },
      { id: "o2", title: "A desk", paid: false },
    ],
  });
  expect((await run(({ guests }) => guests.list())).map((g: any) => g.email).toSorted()).toEqual([
    "bob@example.com",
    "eve@example.com",
  ]);
});

test("a guest removed leaves nothing in the tables nor in their history", async () => {
  const { it, run, bob, eve, past } = await shop();
  expect(await past("orders", "o1")).not.toEqual([]);
  expect(await run(({ guests }) => guests.remove(bob))).toBe(true);
  expect(await run(({ guests }) => guests.get(bob))).toBeUndefined();
  expect(await it.rows(orders)).toMatchObject([{ id: "o3", who: eve }]);
  expect(await it.rows(lines)).toEqual([]);
  for (const [table, row] of [
    ["orders", "o1"],
    ["orders", "o2"],
    ["lines", "l1"],
  ] as const)
    expect(await past(table, row)).toEqual([]);
  expect(await past("orders", "o3")).not.toEqual([]);
  expect(await run(({ guests }) => guests.remove(bob))).toBe(false);
});

test("a row erased leaves its table, its history and what goes with it", async () => {
  const { it, run, past } = await shop();
  const erased = () =>
    run(({ db }) => db.selectFrom("_sf_erased").select(["table", "row"]).execute());
  await run(({ orders }) => orders.delete("o1"));
  await run(({ orders }) => orders.erase("o1"));
  expect((await it.rows(orders)).map((o: any) => o.id)).toEqual(["o3"]);
  expect(await run(({ orders }) => orders.count({}, { trash: "with" }))).toBe(2);
  expect([...(await past("orders", "o1")), ...(await past("lines", "l1"))]).toEqual([]);
  expect(await erased()).toEqual([
    { table: "lines", row: "l1" },
    { table: "orders", row: "o1" },
  ]);
  // Deleted for good before: what is left of it goes too.
  await run(({ orders }) => orders.delete("o3", { forever: true }));
  expect(await past("orders", "o3")).not.toEqual([]);
  await run(({ orders }) => orders.erase("o3"));
  expect(await past("orders", "o3")).toEqual([]);
  // A row that something still points at stays, and the register does not name it.
  await run(async ({ orders, invoices }) => {
    await orders.insert({ id: "o4", who: "x", title: "A rug", paid: false });
    await invoices.insert({ id: "i4", orderId: "o4" });
  });
  await expect(run(({ orders }) => orders.erase("o4"))).rejects.toMatchObject({ code: "CONFLICT" });
  expect(await erased()).toHaveLength(3);
});

test("a guest stays while a row that is not theirs holds one of theirs", async () => {
  const { run, bob } = await shop();
  await run(({ invoices }) => invoices.insert({ id: "i1", orderId: "o1" }));
  await expect(run(({ guests }) => guests.remove(bob))).rejects.toMatchObject({ code: "CONFLICT" });
  expect(await run(({ guests }) => guests.get(bob))).toMatchObject({ id: bob });
});

test("the night erases the guests who did not come for as long as they are kept", async () => {
  const { it, run } = await shop();
  await it.clock.advance("360d");
  expect(await run(({ guests }) => guests.list())).toHaveLength(2);
  await run(({ invoices }) => invoices.insert({ id: "i1", orderId: "o1" }));
  await it.clock.advance("10d");
  // Bob's order is held by an invoice.
  const left = await run(({ guests }) => guests.list());
  expect(left.map((g: any) => g.email)).toEqual(["bob@example.com"]);
  expect((await it.rows(orders)).map((o: any) => o.id)).toEqual(["o1"]);
});

test("a month without that day ends on its last one", () => {
  const since = (keep: string, at: string) => keptSince(keep, new Date(at)).toISOString();
  expect(since("1 months", "2026-03-31T03:17:00Z")).toBe("2026-02-28T03:17:00.000Z");
  expect(since("12 months", "2026-12-25T03:17:00Z")).toBe("2025-12-25T03:17:00.000Z");
  expect(since("90 days", "2026-12-25T03:17:00Z")).toBe("2026-09-26T03:17:00.000Z");
});
