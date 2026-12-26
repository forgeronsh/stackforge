import { query, z } from "@stackforge/sdk";

import { Reservation } from "../domain/entities/reservation.entity.ts";

export const listReservations = query(
  {
    name: "stock.reservations",
    description: "What each order took from the shelf.",
    access: "read",
    input: z.object({}),
    output: z.array(Reservation),
  },
  (_input, { db }) => db.selectFrom("reservations").selectAll().orderBy("id").execute(),
);
