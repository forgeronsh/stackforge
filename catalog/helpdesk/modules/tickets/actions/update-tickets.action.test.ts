import { expect, test } from "vitest";

import { withTicket } from "../../../test-app.ts";
import { saveInbox } from "../../desk/actions/save-inbox.action.ts";
import { saveLabel } from "../../desk/actions/save-label.action.ts";
import { getTicket } from "../queries/get-ticket.query.ts";
import { openTicket } from "./open-ticket.action.ts";
import { updateTickets } from "./update-tickets.action.ts";

test("several tickets change together; the assignee hears once", async () => {
  const { app } = await withTicket();
  await app.run(openTicket, { email: "a@b.test", subject: "Two", text: "Hi", from: "customer" });
  const label = await app.run(saveLabel, { name: "Returns" });
  const { numbers } = await app.run(updateTickets, {
    tickets: [1, "#2", 2],
    assigneeId: "p_bob",
    priority: 1,
    addLabelIds: [label.id],
  });
  expect(numbers).toEqual([1, 2]);
  const { ticket, messages } = await app.run(getTicket, { ticket: 2 });
  expect(ticket).toMatchObject({ assigneeId: "p_bob", priority: 1, labelIds: [label.id] });
  expect(messages.at(-1)?.text).toBe("Assigned to Bob Petit by Ada Martin");
  expect(app.outbox["in-app"]).toMatchObject([
    { to: "p_bob", content: { title: "2 tickets are yours" } },
  ]);
});

test("a ticket moves to an inbox that exists, with a label that exists", async () => {
  const { app } = await withTicket();
  const billing = await app.run(saveInbox, { name: "Billing", address: "billing@moreau.test" });
  await app.run(updateTickets, { tickets: [1], inboxId: billing.id });
  expect((await app.run(getTicket, { ticket: 1 })).messages.at(-1)?.text).toBe(
    "Moved to Billing by Ada Martin",
  );
  for (const wrong of [{ inboxId: "in_none" }, { labelIds: ["lb_none"] }])
    await expect(app.run(updateTickets, { tickets: [1], ...wrong })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
});
