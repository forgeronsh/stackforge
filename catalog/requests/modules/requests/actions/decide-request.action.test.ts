import { expect, test } from "vitest";

import { mount, people, sent } from "../../../test-app.ts";
import { getRequest } from "../queries/get-request.query.ts";
import { listRequests } from "../queries/list-requests.query.ts";
import { decideRequest } from "./decide-request.action.ts";
import { sendRequest } from "./send-request.action.ts";

test("goes from one approver to the next, up to the end", async () => {
  const app = await mount();
  const { id } = await sent(app, 6000);
  await app.as(people.ines).run(decideRequest, { id, approved: true });
  await app.clock.advance("1m");
  const both = await app.run(getRequest, { id });
  expect(both.request.waitingIds).toEqual(["sofia", "camille", "ines"]);
  await app.as(people.sofia).run(decideRequest, { id, approved: true, comment: "Up to €6,000" });
  await app.clock.advance("1m");
  await app.as(people.camille).run(decideRequest, { id, approved: true });
  await app.clock.advance("1m");
  const { request } = await app.run(getRequest, { id });
  // Approved, and Office has the order to place.
  expect(request).toMatchObject({ status: "doing", waitingIds: ["ines"] });
  expect(request.steps[1]!.lanes[0]!.answers).toMatchObject([
    { by: "sofia", ok: true, note: "Up to €6,000" },
  ]);
  expect(app.outbox.email.filter((m) => m.to === "lea@moreau.test")).toHaveLength(1);
  expect(app.logs.filter((l) => l.level === "error")).toEqual([]);
});

test("one no ends it with its reason, for those asked at the same time too", async () => {
  const app = await mount();
  const { id } = await sent(app, 6000);
  await app.as(people.ines).run(decideRequest, { id, approved: true });
  await app.clock.advance("1m");
  await expect(
    app.as(people.sofia).run(decideRequest, { id, approved: false }),
  ).rejects.toMatchObject({ code: "INVALID_INPUT" });
  await app.as(people.sofia).run(decideRequest, { id, approved: false, comment: "Next year" });
  await app.clock.advance("1m");
  expect((await app.run(getRequest, { id })).request).toMatchObject({
    status: "declined",
    waitingIds: [],
  });
  await expect(
    app.as(people.camille).run(decideRequest, { id, approved: true }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  const mail = app.outbox.email.at(-1)!;
  expect(mail).toMatchObject({ to: "lea@moreau.test" });
  expect(JSON.stringify(mail.content)).toContain("Sofia Dupont: Next year");
});

test("only who is asked answers, once", async () => {
  const app = await mount();
  const { id } = await sent(app);
  for (const who of [people.lea, people.sofia, people.camille])
    await expect(app.as(who).run(decideRequest, { id, approved: true })).rejects.toThrow(
      /no longer waits|does not exist/,
    );
  await app.as(people.ines).run(decideRequest, { id, approved: true });
  await expect(
    app.as(people.ines).run(decideRequest, { id, approved: true }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
});

test("the list of what waits follows", async () => {
  const app = await mount();
  const { id } = await sent(app);
  const waits = async (who: keyof typeof people) =>
    (await app.as(people[who]).run(listRequests, { scope: "decide" })).requests.map((r) => r.id);
  expect([await waits("ines"), await waits("sofia")]).toEqual([[id], []]);
  await app.as(people.ines).run(decideRequest, { id, approved: true });
  expect([await waits("ines"), await waits("sofia")]).toEqual([[], [id]]);
});

test("a time off request shows who else of the team is away", async () => {
  const app = await mount();
  const off = (from: string, to: string) => ({
    type: "timeoff",
    values: { kind: "RTT", from, to },
  });
  await app.as(people.nina).run(sendRequest, off("2027-02-01", "2027-02-02"));
  const { id } = await app.as(people.paul).run(sendRequest, off("2027-02-02", "2027-02-03"));
  const seen = await app.run(getRequest, { id });
  expect(seen.warn).toEqual(["Nina Caron is also away on Feb 2 to Feb 3."]);
  expect(seen.team?.rows).toEqual([
    { id: "paul", away: ["2027-02-02", "2027-02-03"], asks: true },
    { id: "nina", away: ["2027-02-02"], asks: false },
  ]);
});
