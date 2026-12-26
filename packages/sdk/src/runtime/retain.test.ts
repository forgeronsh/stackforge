import { expect, it } from "vitest";
import { z } from "zod";

import { app, one, table } from "../index.ts";
import { testApp } from "../testing.ts";

const id = z.string();
const staff = table("staff", {
  row: z.object({ id, name: z.string(), leftAt: z.iso.date().nullable() }),
  retain: { days: 30, after: "leftAt" },
  trash: { days: 90 },
  history: true,
});
const reviews = table("reviews", {
  row: z.object({ id, staffId: id }),
  relations: { staff: one("staff", { by: "staffId", onDelete: "cascade" }) },
});
const contracts = table("contracts", {
  row: z.object({ id, staffId: id }),
  relations: { staff: one("staff", { by: "staffId" }) },
});
const people = app({ id: "test.people", name: "P", description: "P.", permissions: {} } as never);

async function open() {
  const t = testApp({
    app: people,
    definitions: [staff, reviews, contracts],
    now: "2027-01-01T00:00:00Z",
  });
  const ids = async (of: string | typeof staff) =>
    (await t.rows(of as never)).map((r) => r["id"]).join(" ");
  const later = async (days: number) => {
    t.clock.jump(`${days} days`);
    await t.nightly();
  };
  return { t, ids, later };
}

it("erases for good the rows whose time is over, with what follows them", async () => {
  const { t, ids, later } = await open();
  await t.nightly();
  for (const [name, leftAt] of [
    ["ada", "2027-01-01"],
    ["bob", null],
    ["cat", "2027-01-20"],
    ["dan", "2027-01-01"],
  ] as const)
    await t.seed(staff, { id: name, name, leftAt });
  await t.seed(reviews, { id: "r1", staffId: "ada" });
  await t.seed(contracts, { id: "k1", staffId: "dan" });
  await later(29);
  expect(await ids(staff)).toBe("ada bob cat dan");
  await later(2);
  // Another row still points at `dan`.
  expect(await ids(staff)).toBe("bob cat dan");
  expect(await ids("reviews")).toBe("");
  await later(20);
  expect(await ids(staff)).toBe("bob dan");
});

it("waits for an admin before it empties what was there, and follows their choice", async () => {
  const { t, ids, later } = await open();
  await t.seed(staff, { id: "old", name: "Old", leftAt: "2020-01-01" });
  await t.nightly();
  expect(await ids(staff)).toBe("old");
  expect(t.logs.at(-1)).toMatchObject({ level: "warn", fields: { rows: 1 } });
  expect(t.retention.list()).toMatchObject([{ table: "staff", days: null, waiting: 1 }]);
  expect(() => t.retention.set(reviews, 3)).toThrow("retain");
  t.retention.set(staff, 10_000);
  await later(1);
  expect(await ids(staff)).toBe("old");
  t.retention.set(staff, "declared");
  await later(1);
  expect(await ids(staff)).toBe("");
});

it("refuses a time without a date", () => {
  const row = z.object({ id, name: z.string() });
  expect(() => table("t", { row, retain: { days: 0 } })).toThrow("1 to 36,500");
  expect(() => table("t", { row, retain: { days: 3, after: "name" } })).toThrow("not one of its");
});
