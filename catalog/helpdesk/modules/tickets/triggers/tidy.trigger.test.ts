import { expect, test } from "vitest";

import { withTicket } from "../../../test-app.ts";
import { solveTickets } from "../actions/solve-tickets.action.ts";

test("a change is forgotten after a day", async () => {
  const { app } = await withTicket();
  await app.run(solveTickets, { tickets: [1] });
  const kept = (await app.rows("changes")).length;
  expect(kept).toBeGreaterThan(0);
  await app.clock.advance("3 days");
  expect(await app.rows("changes")).toEqual([]);
});
