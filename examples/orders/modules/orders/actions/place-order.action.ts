import { action, z } from "@stackforge/sdk";

import { Order } from "../domain/entities/order.entity.ts";

export const placeOrder = action(
  {
    name: "orders.place",
    description: "Place an order. The apps that listen to order-placed hear of it.",
    access: "write",
    input: z.object({ item: z.string().min(1).max(60), quantity: z.int().min(1).max(1000) }),
    output: Order,
    emits: ["order.placed"],
  },
  async (input, { orders, ids, events }) => {
    const order = await orders.insert({ id: ids.next("ord"), ...input, readyBy: null });
    events.emit("order.placed", { orderId: order.id, ...input });
    return order;
  },
);
