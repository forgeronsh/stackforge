import { expect, test } from "vitest";

import { withTicket } from "../../../test-app.ts";
import { getTicket } from "../queries/get-ticket.query.ts";
import { sideChat } from "./side-chat.action.ts";

test("a side chat by mail goes to its address only, and goes on under the same id", async () => {
  const { app } = await withTicket();
  await app.run(sideChat, { ticket: 1, text: "Is it there?", to: { email: "gate3@depot.test" } });
  const side = async () =>
    (await app.run(getTicket, { ticket: 1 })).messages.filter((m) => m.kind === "side");
  const [first] = await side();
  await app.run(sideChat, { ticket: 1, text: "Any news?", sideId: first?.side?.id });
  await app.clock.advance("1 minute");
  expect(app.outbox.email.map((m) => m.to)).toEqual(["gate3@depot.test", "gate3@depot.test"]);
  expect((await side()).map((m) => m.side)).toEqual([first?.side, first?.side]);
  // The customer still waits.
  expect((await app.run(getTicket, { ticket: 1 })).ticket.state).toBe("open");
});

test("a member is told in the app, and answers there", async () => {
  const { app, bob } = await withTicket();
  await app.run(sideChat, { ticket: 1, text: "Is it there?", to: { personId: "p_bob" } });
  expect(app.outbox["in-app"]).toMatchObject([{ to: "p_bob" }]);
  const [first] = (await bob.run(getTicket, { ticket: 1 })).messages.filter(
    (m) => m.kind === "side",
  );
  expect(first?.side?.name).toBe("Bob Petit");
  await bob.run(sideChat, { ticket: 1, text: "Yes", sideId: first?.side?.id });
  expect(app.outbox.email).toHaveLength(0);
  await expect(bob.run(sideChat, { ticket: 1, text: "Yes" })).rejects.toMatchObject({
    code: "INVALID_INPUT",
  });
});
