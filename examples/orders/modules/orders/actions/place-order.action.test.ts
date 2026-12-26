import { testApp } from "@stackforge/sdk/testing";
import { expect, test } from "vitest";

import app from "../../../app.ts";
import { ordersBridge } from "../../../bridges/orders.bridge.ts";
import { orders } from "../data/tables/orders.table.ts";
import { orderPlaced } from "../events/order-placed.event.ts";
import { markReady } from "./mark-ready.action.ts";
import { placeOrder } from "./place-order.action.ts";

test("an order placed is told to the other apps", async () => {
  const t = testApp({
    app,
    definitions: [ordersBridge, orders, orderPlaced, placeOrder, markReady],
  });
  const order = await t.run(placeOrder, { item: "Blue pens", quantity: 12 });
  expect(t.events.published("order-placed")).toEqual([
    { orderId: order.id, item: "Blue pens", quantity: 12 },
  ]);
});
