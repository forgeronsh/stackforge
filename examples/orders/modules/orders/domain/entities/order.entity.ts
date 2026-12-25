import { entity, z } from "@stackforge/sdk";

export const Order = entity(
  "Order",
  z.object({
    id: z.string(),
    item: z.string(),
    quantity: z.int().min(1),
    /** Who said it is ready: a person, or the app that did it by itself. */
    readyBy: z.string().nullable(),
  }),
);
