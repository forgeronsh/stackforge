import { event, z } from "@stackforge/sdk";

export const orderPlaced = event({
  name: "order.placed",
  description: "A customer ordered something.",
  payload: z.object({ orderId: z.string(), item: z.string(), quantity: z.int().min(1) }),
});
