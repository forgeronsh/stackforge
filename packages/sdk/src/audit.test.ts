import { describe, expect, it } from "vitest";
import { z } from "zod";

import { action, app } from "./index.ts";
import { testApp } from "./testing.ts";

const sales = app({ id: "moreau.sales", name: "Sales", modules: ["quotes"] });

const approve = action(
  {
    name: "quotes.approve",
    description: "Approve a discount.",
    access: "read",
    input: z.object({ rate: z.number(), fail: z.boolean().default(false) }),
  },
  async ({ rate, fail }, { audit }) => {
    audit.record("discount.approved", { rate });
    if (fail) throw new Error("No.");
    return { rate };
  },
);

describe("ctx.audit.record", () => {
  it("is kept by the host with the person, once the action is done", async () => {
    const t = testApp({ app: sales, definitions: [approve] });
    await t.run(approve, { rate: 12.5 });
    expect(t.audit).toMatchObject([
      {
        op: "audit.record",
        resource: "discount.approved",
        details: '{"rate":12.5}',
        actor: { kind: "user", id: "p_test" },
      },
    ]);
    // An action that fails approved nothing.
    await expect(t.run(approve, { rate: 50, fail: true })).rejects.toThrow("No.");
    expect(t.audit).toHaveLength(1);
    expect(t.records).toHaveLength(1);
  });
});
