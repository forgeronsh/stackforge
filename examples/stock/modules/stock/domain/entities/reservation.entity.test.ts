import { expect, test } from "vitest";

import { Reservation } from "./reservation.entity.ts";

test("a reservation takes one item or more", () => {
  expect(() => Reservation.create({ id: "o", item: "Pens", quantity: 0 })).toThrow(
    /too_small|at least/i,
  );
});
