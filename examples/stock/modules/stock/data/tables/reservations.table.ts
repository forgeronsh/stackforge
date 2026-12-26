import { table } from "@stackforge/sdk";

import { Reservation } from "../../domain/entities/reservation.entity.ts";

export const reservations = table("reservations", {
  description: "What each order took from the shelf.",
  row: Reservation,
});
