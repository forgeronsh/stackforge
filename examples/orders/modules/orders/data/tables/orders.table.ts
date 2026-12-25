import { table } from "@stackforge/sdk";

import { Order } from "../../domain/entities/order.entity.ts";

export const orders = table("orders", { description: "Every order.", row: Order });
