import { entity, z } from "@stackforge/sdk";

/** What an order took from the shelf: its id is the order's, so an order is reserved once. */
export const Reservation = entity(
  "Reservation",
  z.object({ id: z.string(), item: z.string(), quantity: z.int().min(1) }),
);
