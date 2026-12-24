import { describe, expect, it } from "vitest";
import { z } from "zod";

import { action, app, query } from "../index.ts";
import { testApp } from "../testing.ts";

const shop = app({ id: "test.shop", name: "Shop", permissions: {} } as never);
const issue = action(
  {
    name: "invoices.issue",
    description: "Gives numbers.",
    access: "write",
    input: z.object({ per: z.string().optional(), many: z.int(), fail: z.boolean().optional() }),
    output: z.array(z.int()),
  },
  async ({ per, many, fail }, { sequences }) => {
    const numbers = await Promise.all(
      Array.from({ length: many }, () =>
        sequences.next("invoice", per === undefined ? {} : { per }),
      ),
    );
    if (fail === true) throw new Error("not issued");
    return numbers;
  },
);
const skip = action(
  {
    name: "invoices.skip",
    description: "Takes over another tool.",
    access: "write",
    input: z.object({ to: z.int() }),
    output: z.int(),
  },
  async ({ to }, { sequences }) => {
    await sequences.skipTo("invoice", to);
    return sequences.last("invoice");
  },
);
const peek = query(
  {
    name: "invoices.peek",
    description: "A query that takes a number.",
    access: "read",
    input: z.object({}),
    output: z.int(),
  },
  (_input, { sequences }) => sequences.next("invoice"),
);

const open = () => testApp({ app: shop, definitions: [issue, skip, peek] });

describe("sequences", () => {
  it("give 1, 2, 3 to each series, also asked at once", async () => {
    const t = open();
    expect(await t.run(issue, { many: 3 })).toEqual([1, 2, 3]);
    expect(await t.run(issue, { many: 1, per: "2026" })).toEqual([1]);
    expect(await t.run(issue, { many: 1 })).toEqual([4]);
  });

  it("take back the number of an action that fails", async () => {
    const t = open();
    await expect(t.run(issue, { many: 2, fail: true })).rejects.toThrow("not issued");
    expect(await t.run(issue, { many: 1 })).toEqual([1]);
  });

  it("give each number once to callers at the same time", async () => {
    const t = open();
    const all = await Promise.all(Array.from({ length: 40 }, () => t.run(issue, { many: 1 })));
    expect(all.flat().sort((a, b) => a - b)).toEqual(Array.from({ length: 40 }, (_, i) => i + 1));
  });

  it("start after the numbers of another tool, and never go back", async () => {
    const t = open();
    expect(await t.run(skip, { to: 120 })).toBe(120);
    expect(await t.run(skip, { to: 5 })).toBe(120);
    expect(await t.run(issue, { many: 1 })).toEqual([121]);
  });

  it("are refused in a query", async () => {
    const t = open();
    await expect(t.run(peek, {})).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
