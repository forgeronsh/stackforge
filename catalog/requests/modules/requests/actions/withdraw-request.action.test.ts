import { expect, test } from "vitest";

import { mount, people, sent } from "../../../test-app.ts";
import { getRequest } from "../queries/get-request.query.ts";
import { decideRequest } from "./decide-request.action.ts";
import { withdrawRequest } from "./withdraw-request.action.ts";

test("nobody is asked any more, and no reminder leaves", async () => {
  const app = await mount();
  const { id } = await sent(app);
  await app.clock.advance("1m");
  const mails = app.outbox.email.length;
  await app.as(people.lea).run(withdrawRequest, { id });
  expect((await app.run(getRequest, { id })).request).toMatchObject({
    status: "withdrawn",
    waitingIds: [],
  });
  await expect(app.as(people.ines).run(decideRequest, { id, approved: true })).rejects.toThrow(
    /no longer waits/,
  );
  await app.clock.advance("10 days");
  expect(app.outbox.email).toHaveLength(mails);
});
