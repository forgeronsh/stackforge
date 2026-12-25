import { describe, expect, it } from "vitest";
import { z } from "zod";

import { action, app } from "../index.ts";
import { testApp } from "../testing.ts";

const shop = app({ id: "test.shop", name: "Shop", description: "Limited calls." } as never);

const limited = (per: "person" | "app", max = 2, window = "1h") =>
  action(
    {
      name: "orders.export",
      description: "Exports the orders.",
      access: "read",
      input: z.object({ month: z.int() }),
      output: z.object({ month: z.int() }),
      rateLimit: { per, max, window },
    },
    async ({ month }) => ({ month }),
  );

const start = (operation: ReturnType<typeof limited>) => {
  const t = testApp({ app: shop, definitions: [operation] });
  return { t, as: (id: string) => t.as({ id, levels: ["read"] }) };
};

const HOUR = 3_600_000;

describe("the rate limit of an action", () => {
  it("refuses the calls past the maximum, with the wait, then allows them again", async () => {
    const run = limited("person");
    const { t, as } = start(run);
    const marie = as("marie");
    await marie.run(run, { month: 1 });
    await marie.run(run, { month: 2 });
    const refused = await marie.run(run, { month: 3 }).catch((e: unknown) => e);
    expect(refused).toMatchObject({ code: "RATE_LIMITED", status: 429 });
    const wait = (refused as { details: { retryAfter: number } }).details.retryAfter;
    expect(wait).toBeGreaterThanOrEqual(3600);
    expect(wait).toBeLessThanOrEqual(3660);
    await t.clock.advance((wait - 1) * 1000);
    await expect(marie.run(run, { month: 3 })).rejects.toMatchObject({ code: "RATE_LIMITED" });
    await t.clock.advance(1000);
    await expect(marie.run(run, { month: 3 })).resolves.toEqual({ month: 3 });
  });

  it("never allows more than the maximum in any window, around an hour's end too", async () => {
    const run = limited("app", 5);
    const { t, as } = start(run);
    const allowed: number[] = [];
    for (let minute = 0; minute < 300; minute += 7) {
      const ok = await as("marie")
        .run(run, { month: 1 })
        .then(
          () => true,
          () => false,
        );
      if (ok) allowed.push(t.clock.now().getTime());
      await t.clock.advance(7 * 60_000);
    }
    for (const at of allowed)
      expect(allowed.filter((x) => x >= at && x < at + HOUR).length).toBeLessThanOrEqual(5);
    expect(allowed.length).toBeGreaterThanOrEqual(20);
  });

  it("counts each person apart, or everyone together", async () => {
    const own = limited("person", 1);
    const a = start(own);
    await a.as("marie").run(own, { month: 1 });
    await a.as("paul").run(own, { month: 1 });
    const shared = limited("app", 1);
    const b = start(shared);
    await b.as("marie").run(shared, { month: 1 });
    await expect(b.as("paul").run(shared, { month: 1 })).rejects.toMatchObject({
      code: "RATE_LIMITED",
    });
  });

  it("does not count a call refused for its input or its access", async () => {
    const run = limited("app", 1);
    const { t, as } = start(run);
    await expect(as("marie").run(run, { month: "x" } as never)).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });
    await expect(t.as({ id: "paul", levels: [] }).run(run, { month: 1 })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(as("marie").run(run, { month: 1 })).resolves.toEqual({ month: 1 });
  });
});
