import { expect, test } from "vitest";

import { withTicket } from "../../../test-app.ts";
import { inboxAddress } from "./inbox-address.query.ts";

test("an admin gets the address to forward an inbox to, always the same", async () => {
  const { app, inbox, bob } = await withTicket();
  const { address } = await app.run(inboxAddress, { id: inbox.id });
  expect(address).toMatch(/^r-[0-9a-z]{20}\.forgeron\.helpdesk@/);
  expect(await app.run(inboxAddress, { id: inbox.id })).toEqual({ address });
  await expect(bob.run(inboxAddress, { id: inbox.id })).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
});
