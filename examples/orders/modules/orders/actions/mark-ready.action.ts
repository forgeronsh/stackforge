import { action, domainError, z } from "@stackforge/sdk";

export const markReady = action(
  {
    name: "orders.markReady",
    description: "Say that an order is ready to ship. Saying it twice changes nothing.",
    access: "write",
    input: z.object({ orderId: z.string() }),
    output: z.object({ readyBy: z.string() }),
  },
  async ({ orderId }, { orders, person }) => {
    const order = await orders.find(orderId);
    if (!order) throw domainError("NOT_FOUND", `No order ${orderId}.`);
    const readyBy = order.readyBy ?? person.id;
    if (order.readyBy === null) await orders.update({ ...order, readyBy });
    return { readyBy };
  },
);
