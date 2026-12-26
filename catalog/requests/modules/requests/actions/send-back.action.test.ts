import { expect, test } from "vitest";

import { mount, people, sent } from "../../../test-app.ts";
import { getRequest } from "../queries/get-request.query.ts";
import { decideRequest } from "./decide-request.action.ts";
import { sendBack } from "./send-back.action.ts";
import { sendRequest } from "./send-request.action.ts";

test("goes back with what to change, and returns to the same people", async () => {
  const app = await mount();
  const { id, num } = await sent(app);
  await app.as(people.ines).run(sendBack, { id, comment: "Add a second quote" });
  const back = await app.as(people.lea).run(getRequest, { id });
  expect(back.request).toMatchObject({ status: "sent-back", backById: "ines", waitingIds: [] });
  expect(back.notes.map((n) => n.text)).toEqual(["Add a second quote"]);
  await expect(
    app.as(people.ines).run(decideRequest, { id, approved: true }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  await app.clock.advance("1m");

  const values = { ...back.request.values, amount: "900" };
  const again = await app.as(people.lea).run(sendRequest, { id, type: "purchase", values });
  expect(again).toEqual({ id, num });
  await app.clock.advance("1m");
  await app.as(people.ines).run(decideRequest, { id, approved: true });
  const { request } = await app.run(getRequest, { id });
  expect(request).toMatchObject({ amount: 900, waitingIds: ["sofia"], round: 2 });
});

test("only who is asked sends back", async () => {
  const app = await mount();
  const { id } = await sent(app);
  await expect(app.run(sendBack, { id, comment: "No" })).rejects.toMatchObject({
    code: "CONFLICT",
  });
});
