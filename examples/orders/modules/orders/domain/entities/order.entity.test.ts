import { expect, test } from "vitest";

import { Order } from "./order.entity.ts";

test("an order is of one item or more", () => {
  expect(() => Order.create({ id: "o", item: "Pens", quantity: 0, readyBy: null })).toThrow(
    /too_small|at least/i,
  );
});
