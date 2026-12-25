import { testApp } from "@stackforge/sdk/testing";
import { expect, test } from "vitest";

import app from "../../../app.ts";
import { orders } from "../data/tables/orders.table.ts";
import { listOrders } from "./list-orders.query.ts";

test("lists the orders, with who said they are ready", async () => {
  const t = testApp({ app, definitions: [orders, listOrders] });
  await t.seed(orders, { id: "ord_1", item: "Pens", quantity: 2, readyBy: "local.stock" });
  expect(await t.run(listOrders, {})).toEqual([
    { id: "ord_1", item: "Pens", quantity: 2, readyBy: "local.stock" },
  ]);
});
