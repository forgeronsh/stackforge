// What Stock uses of Orders. The schemas are Stock's own copy of the contracts: the build hashes
// them, and nothing is told or called once the installed Orders promises something else.
import { consume, z } from "@stackforge/sdk";

export const orderPlaced = consume({
  name: "order-placed",
  app: "local.orders",
  event: "order-placed",
  major: 1,
  payload: z.object({ orderId: z.string(), item: z.string(), quantity: z.int().min(1) }),
});

export const markReady = consume({
  name: "mark-ready",
  app: "local.orders",
  operation: "mark-ready",
  major: 1,
  input: z.object({ orderId: z.string() }),
  output: z.object({ readyBy: z.string() }),
  unattended: true,
});
