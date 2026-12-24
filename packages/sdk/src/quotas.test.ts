import { describe, expect, it } from "vitest";
import { z } from "zod";

import { action, app } from "./index.ts";
import { testApp } from "./testing.ts";

const shop = app({
  id: "moreau.shop",
  name: "Shop",
  modules: ["orders"],
  permissions: {
    "network.fetch": { level: "sensitive", why: "Charge the orders.", targets: ["api.pay.fr"] },
  },
});

const pay = action(
  { name: "orders.pay", description: "Pays.", access: "read", input: z.object({}) },
  async (_input, { http }) => (await http.fetch("https://api.pay.fr/x")).status,
);

describe("testApp({ quotas })", () => {
  it("plays an app that reached its limit", async () => {
    const t = testApp({
      app: shop,
      definitions: [pay],
      quotas: { http_calls: 1 },
      fetch: async () => new Response("ok"),
    });
    expect(await t.run(pay, {})).toBe(200);
    await expect(t.run(pay, {})).rejects.toMatchObject({ code: "RATE_LIMITED" });
  });
});
