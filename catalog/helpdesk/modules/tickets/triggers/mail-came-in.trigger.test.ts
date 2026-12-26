import { expect, test } from "vitest";

import { withTicket } from "../../../test-app.ts";
import { saveInbox } from "../../desk/actions/save-inbox.action.ts";
import { saveReply } from "../../desk/actions/save-reply.action.ts";
import { saveRule } from "../../desk/actions/save-rule.action.ts";
import { inboxAddress } from "../../desk/queries/inbox-address.query.ts";
import { mergeTickets } from "../actions/merge-tickets.action.ts";
import { openTicket } from "../actions/open-ticket.action.ts";
import { replyTicket } from "../actions/reply-ticket.action.ts";
import { sideChat } from "../actions/side-chat.action.ts";
import { updateTickets } from "../actions/update-tickets.action.ts";
import { getTicket } from "../queries/get-ticket.query.ts";

const JULIEN = "julien@transalp.test";

test("a mail forwarded to an inbox opens a ticket there, its files with it", async () => {
  const { app } = await withTicket();
  const billing = await app.run(saveInbox, { name: "Billing", address: "billing@moreau.test" });
  const { address } = await app.run(inboxAddress, { id: billing.id });
  const mail = {
    to: address!,
    from: { email: "Lea@Transalp.test", name: "Léa Roy" },
    subject: "Invoice 12",
    text: "It is wrong",
    headers: { "Message-ID": "<a@transalp.test>" },
    attachments: [{ filename: "12.pdf", contentType: "application/pdf", content: "%PDF" }],
  };
  await app.inbox.receive(mail);
  await app.inbox.receive(mail);
  const { ticket, contact, customer, messages } = await app.run(getTicket, { ticket: 2 });
  expect(ticket).toMatchObject({ subject: "Invoice 12", inboxId: billing.id, state: "open" });
  expect(ticket.replyDue).not.toBeNull();
  expect(contact).toMatchObject({ name: "Léa Roy", email: "lea@transalp.test" });
  expect(customer?.name).toBe("Transalp");
  expect(messages).toMatchObject([
    { kind: "in", text: "It is wrong", files: [{ name: "12.pdf", size: 4 }] },
  ]);
  await expect(app.run(getTicket, { ticket: 3 })).rejects.toMatchObject({ code: "NOT_FOUND" });
});

test("the customer answers our reply: the same ticket opens again, without the quote", async () => {
  const { app } = await withTicket();
  await app.run(updateTickets, { tickets: [1], assigneeId: "p_bob" });
  await app.run(replyTicket, { ticket: 1, text: "It left today", solve: true });
  await app.clock.advance("1 minute");
  const sent = app.outbox.email[0]!;
  await app.inbox.reply(sent, { from: JULIEN, text: "Not here yet" });
  await app.inbox.reply(sent, { from: "compta@transalp.test", text: "Nor here", verified: false });
  const { ticket, messages } = await app.run(getTicket, { ticket: 1 });
  expect(ticket.state).toBe("open");
  expect(messages.filter((m) => m.kind === "in").map((m) => m.text)).toEqual([
    "Did you send it?",
    "Not here yet",
    "Nor here",
  ]);
  expect(messages.slice(-2).map((m) => m.text)).toEqual([
    "This answer came from compta@transalp.test",
    "Nothing proves that compta@transalp.test wrote this mail",
  ]);
  expect(app.outbox["in-app"].map((n) => n.to)).toContain("p_bob");
});

test("an answer follows its ticket when it was merged, and stays in its side chat", async () => {
  const { app } = await withTicket();
  await app.run(sideChat, { ticket: 1, text: "Did it leave?", to: { email: "dock@carrier.test" } });
  await app.clock.advance("1 minute");
  await app.run(openTicket, {
    email: JULIEN,
    subject: "Again",
    text: "Hello?",
    from: "customer",
  });
  await app.run(mergeTickets, { ticket: 1, into: 2 });
  await app.inbox.reply(app.outbox.email[0]!, { from: "dock@carrier.test", text: "Yes" });
  const { messages } = await app.run(getTicket, { ticket: 2 });
  expect(messages.filter((m) => m.kind === "side")).toMatchObject([
    { text: "Did it leave?" },
    { text: "Yes", authorId: null, side: { email: "dock@carrier.test" } },
  ]);
});

test("a rule that answers a robot stops after 20 mails in a day", async () => {
  const { app } = await withTicket();
  const reply = await app.run(saveReply, { name: "Got it", text: "We have it" });
  await app.run(saveRule, {
    when: { on: "opened" },
    conditions: [],
    steps: [{ do: "reply", replyId: reply.id }],
  });
  for (let n = 0; n < 22; n += 1)
    await app.inbox.receive({ to: "support", from: "robot@loop.test", subject: "Hi", text: "Hi" });
  await app.clock.advance("1 minute");
  expect(app.outbox.email).toHaveLength(20);
  expect(app.outbox.email[0]?.content).toMatchObject({
    headers: { "Auto-Submitted": "auto-replied" },
  });
});
