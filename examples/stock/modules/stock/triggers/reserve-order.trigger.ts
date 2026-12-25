import { on, trigger } from "@stackforge/sdk";

import { markReady, orderPlaced } from "../../../bridges/orders.consume.ts";

/**
 * Runs for Stock itself, not for whoever placed the order. When it fails it runs again: both steps
 * can be done twice without harm.
 */
export const reserveOrder = trigger(
  {
    name: "reserve-order",
    on: on.bridge(orderPlaced),
    description: "Reserve what was ordered, then tell Orders it is ready.",
  },
  async ({ data }, { reservations, bridges }) => {
    const { orderId, item, quantity } = data;
    if (!(await reservations.find(orderId)))
      await reservations.insert({ id: orderId, item, quantity });
    await bridges.call(markReady, { orderId });
  },
);
