import { expect, test } from "vitest";

import { withTicket } from "../../../test-app.ts";
import { openTicket } from "../actions/open-ticket.action.ts";
import { getTicket } from "./get-ticket.query.ts";

test("a ticket shows the others of the same customer; an unknown number is NOT_FOUND", async () => {
  const { app } = await withTicket();
  await app.run(openTicket, { email: "b@transalp.test", subject: "B", text: "Hi" });
  await app.run(openTicket, { email: "b@other.test", subject: "C", text: "Hi" });
  const { others, contact } = await app.run(getTicket, { ticket: 1 });
  expect(others.map((t) => t.number)).toEqual([2]);
  expect(contact.name).toBe("Julien Arnaud");
  await expect(app.run(getTicket, { ticket: 99 })).rejects.toMatchObject({ code: "NOT_FOUND" });
});
