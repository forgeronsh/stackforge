import { expect, test } from "vitest";

import { withTicket } from "../../../test-app.ts";
import { updateTickets } from "../actions/update-tickets.action.ts";
import { countTickets } from "./count-tickets.query.ts";

test("counts what is mine and what is nobody's", async () => {
  const { app, bob } = await withTicket();
  expect(await bob.run(countTickets, {})).toEqual({ mine: 0, unassigned: 1 });
  await app.run(updateTickets, { tickets: [1], assigneeId: "p_bob" });
  expect(await bob.run(countTickets, {})).toEqual({ mine: 1, unassigned: 0 });
});
