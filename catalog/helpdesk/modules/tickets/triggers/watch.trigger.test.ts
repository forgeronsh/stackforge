import { expect, test } from "vitest";

import { withTicket } from "../../../test-app.ts";
import { saveReply } from "../../desk/actions/save-reply.action.ts";
import { saveRule } from "../../desk/actions/save-rule.action.ts";
import { replyTicket } from "../actions/reply-ticket.action.ts";
import { snoozeTickets } from "../actions/snooze-tickets.action.ts";
import { updateTickets } from "../actions/update-tickets.action.ts";
import { getTicket } from "../queries/get-ticket.query.ts";

test("a snoozed ticket comes back at its hour, and its assignee hears", async () => {
  const { app } = await withTicket();
  await app.run(updateTickets, { tickets: [1], assigneeId: "p_bob" });
  await app.run(snoozeTickets, { tickets: [1], until: new Date("2027-01-04T11:00:00Z") });
  await app.clock.advance("90 minutes");
  expect((await app.run(getTicket, { ticket: 1 })).ticket.state).toBe("snoozed");
  await app.clock.advance("40 minutes");
  expect((await app.run(getTicket, { ticket: 1 })).ticket.state).toBe("open");
  expect(app.outbox["in-app"].at(-1)).toMatchObject({
    to: "p_bob",
    content: { title: "#1 is back from its snooze" },
  });
});

test("a silent customer gets one reminder, then the ticket is solved", async () => {
  const { app } = await withTicket();
  const reminder = await app.run(saveReply, {
    name: "Reminder",
    text: "{{first_name}}, all good?",
  });
  const silent = (days: number) => ({ on: "silent" as const, days });
  await app.run(saveRule, { when: silent(1), steps: [{ do: "reply", replyId: reminder.id }] });
  await app.run(saveRule, { when: silent(2), steps: [{ do: "solve" }] });
  await app.run(replyTicket, { ticket: 1, text: "Did it arrive?" });
  await app.clock.advance("30 hours");
  expect(app.outbox.email).toHaveLength(2);
  expect(app.outbox.email[1]).toMatchObject({
    content: { text: expect.stringContaining("Julien, all good?") },
  });
  expect((await app.run(getTicket, { ticket: 1 })).ticket.state).toBe("waiting");
  await app.clock.advance("19 hours");
  const { ticket, messages } = await app.run(getTicket, { ticket: 1 });
  expect(ticket.state).toBe("solved");
  expect(messages.at(-1)?.text).toBe("Solved, by a rule");
  expect(app.outbox.email).toHaveLength(2);
});

test("the assignee hears once that a reply is due soon", async () => {
  const { app } = await withTicket();
  await app.run(updateTickets, { tickets: [1], assigneeId: "p_bob" });
  await app.run(saveRule, { when: { on: "due", minutes: 15 }, steps: [{ do: "tell" }] });
  const told = () =>
    app.outbox["in-app"].filter((n) => JSON.stringify(n).includes("needs a reply")).length;
  await app.clock.advance("3 hours");
  expect(told()).toBe(0);
  await app.clock.advance("2 hours");
  expect(told()).toBe(1);
});
