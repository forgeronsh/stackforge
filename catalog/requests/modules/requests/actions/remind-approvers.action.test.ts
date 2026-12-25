import { expect, test } from "vitest";

import { mount, people, sent } from "../../../test-app.ts";
import { decideRequest } from "./decide-request.action.ts";
import { remindApprovers } from "./remind-approvers.action.ts";

const late = (app: Awaited<ReturnType<typeof mount>>) =>
  app.outbox.email.filter((m) => JSON.stringify(m.content).includes("Still waiting"));

test("reminds those it waits for, not twice in a row", async () => {
  const app = await mount();
  const { id } = await sent(app);
  const lea = app.as(people.lea);
  expect(await lea.run(remindApprovers, { id })).toEqual({ reminded: 1 });
  expect(late(app).map((m) => m.to)).toEqual(["ines@moreau.test"]);
  await expect(lea.run(remindApprovers, { id })).rejects.toMatchObject({ code: "CONFLICT" });
  await app.clock.advance("5h");
  await lea.run(remindApprovers, { id });
});

test("a late request reminds by itself, once for each step", async () => {
  const app = await mount();
  const { id } = await sent(app);
  await app.clock.advance("2 days");
  expect(late(app)).toHaveLength(0);
  await app.clock.advance("5 days");
  expect(late(app).map((m) => m.to)).toEqual(["ines@moreau.test"]);
  await app.as(people.ines).run(decideRequest, { id, approved: true });
  await app.clock.advance("7 days");
  expect(late(app).map((m) => m.to)).toEqual(["ines@moreau.test", "sofia@moreau.test"]);
});
