import { testApp } from "@stackforge/sdk/testing";
import { expect, test } from "vitest";

import app from "../../../app.ts";
import { reservations } from "../data/tables/reservations.table.ts";
import { listReservations } from "./list-reservations.query.ts";

test("lists what each order took", async () => {
  const t = testApp({ app, definitions: [reservations, listReservations] });
  await t.seed(reservations, { id: "ord_1", item: "Pens", quantity: 2 });
  expect(await t.run(listReservations, {})).toEqual([{ id: "ord_1", item: "Pens", quantity: 2 }]);
});
