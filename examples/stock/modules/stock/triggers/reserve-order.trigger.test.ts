import { StackforgeError } from "@stackforge/sdk";
import { testApp } from "@stackforge/sdk/testing";
import { expect, test } from "vitest";

import stock from "../../../app.ts";
import { markReady, orderPlaced } from "../../../bridges/orders.consume.ts";
import { reservations } from "../data/tables/reservations.table.ts";
import { reserveOrder } from "./reserve-order.trigger.ts";

const order = { orderId: "ord_1", item: "Blue pens", quantity: 12 };

test("reserves the order once and tells Orders, as the app itself", async () => {
  const ready: unknown[] = [];
  let down = true;
  const app = testApp({
    app: stock,
    definitions: [orderPlaced, markReady, reservations, reserveOrder],
    providers: {
      "local.orders": {
        "mark-ready": (input, by) => {
          if (down) throw new StackforgeError("UNAVAILABLE", "Orders restarts.");
          ready.push({ input, by });
          return { readyBy: by };
        },
      },
    },
  });
  await app.tell(orderPlaced, order);
  // It failed: nothing is kept of it, and it runs again.
  expect(await app.rows(reservations)).toHaveLength(0);
  down = false;
  await app.clock.advance("1 minute");
  expect(await app.rows(reservations)).toHaveLength(1);
  expect(ready).toEqual([{ input: { orderId: "ord_1" }, by: "local.stock" }]);
});
