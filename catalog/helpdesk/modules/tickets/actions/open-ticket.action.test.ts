import { expect, test } from "vitest";

import { mount, withTicket } from "../../../test-app.ts";
import { saveRule } from "../../desk/actions/save-rule.action.ts";
import { getTicket } from "../queries/get-ticket.query.ts";
import { openTicket } from "./open-ticket.action.ts";

test("a customer who writes gets a number and a time to be answered by", async () => {
  const { app, ticket } = await withTicket();
  expect(ticket).toMatchObject({ number: 1, state: "open", assigneeId: null, firstReplyAt: null });
  const got = await app.run(getTicket, { ticket: 1 });
  expect(got.messages).toMatchObject([{ kind: "in", text: "Did you send it?" }]);
  expect(got.customer?.name).toBe("Transalp");
  expect(app.outbox.email).toHaveLength(0);
});

test("we write first: it is ours, the mail leaves, and it waits for the customer", async () => {
  const { app } = await withTicket();
  const ticket = await app.run(openTicket, {
    email: "ines@transalp.test",
    subject: "Your delivery",
    text: "It comes on Monday.",
  });
  expect(ticket).toMatchObject({ number: 2, state: "waiting", assigneeId: "p_ada" });
  await app.clock.advance("1 minute");
  expect(app.outbox.email[0]).toMatchObject({
    to: "ines@transalp.test",
    content: { subject: "Your delivery [#2]" },
  });
  // The address has the domain of a customer: the person joins it.
  expect((await app.run(getTicket, { ticket: 2 })).customer?.name).toBe("Transalp");
});

test("the rules about new tickets run at once", async () => {
  const { app } = await withTicket();
  await app.run(saveRule, {
    when: { on: "opened" },
    conditions: [{ field: "subject", op: "contains", value: "return" }],
    steps: [
      { do: "priority", priority: 2 },
      { do: "assign", personId: "p_bob" },
    ],
  });
  const open = (subject: string) =>
    app.run(openTicket, { email: "j@transalp.test", subject, text: "Hi", from: "customer" });
  expect(await open("A return")).toMatchObject({ priority: 2, assigneeId: "p_bob" });
  expect(await open("An invoice")).toMatchObject({ priority: 0, assigneeId: null });
  expect((await app.run(getTicket, { ticket: 2 })).messages.at(-1)?.text).toBe(
    "Priority set to High, assigned to Bob Petit, by a rule",
  );
  expect(app.outbox["in-app"]).toMatchObject([{ content: { title: "#2 is yours" } }]);
});

test("a desk without an inbox says so", async () => {
  await expect(
    mount().run(openTicket, { email: "a@b.test", subject: "Hi", text: "Hi" }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
});
