import { testApp } from "@stackforge/sdk/testing";
import { expect, test } from "vitest";

import app from "../../../app.ts";
import { orders } from "../data/tables/orders.table.ts";
import { markReady } from "./mark-ready.action.ts";

test("an order is ready once, whoever says it again", async () => {
  const t = testApp({ app, definitions: [orders, markReady] });
  await t.seed(orders, { id: "ord_1", item: "Pens", quantity: 2, readyBy: "local.stock" });
  await t.seed(orders, { id: "ord_2", item: "Pens", quantity: 2, readyBy: null });
  expect(await t.run(markReady, { orderId: "ord_1" })).toEqual({ readyBy: "local.stock" });
  const first = await t.run(markReady, { orderId: "ord_2" });
  expect((await t.rows(orders)).find((o) => o.id === "ord_2")?.readyBy).toBe(first.readyBy);
  await expect(t.run(markReady, { orderId: "ord_3" })).rejects.toMatchObject({ code: "NOT_FOUND" });
});
