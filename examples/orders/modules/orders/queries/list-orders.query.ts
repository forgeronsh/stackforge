import { query, z } from "@stackforge/sdk";

import { Order } from "../domain/entities/order.entity.ts";

export const listOrders = query(
  {
    name: "orders.list",
    description: "Every order, and who said it is ready.",
    access: "read",
    input: z.object({}),
    output: z.array(Order),
  },
  (_input, { db }) => db.selectFrom("orders").selectAll().orderBy("id").execute(),
);
