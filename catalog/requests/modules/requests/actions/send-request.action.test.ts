import { expect, test } from "vitest";

import { bare, mount, people, sent } from "../../../test-app.ts";
import { saveType } from "../../types/actions/save-type.action.ts";
import { requests } from "../data/tables/requests.table.ts";
import { getRequest } from "../queries/get-request.query.ts";
import { decideRequest } from "./decide-request.action.ts";
import { sendRequest } from "./send-request.action.ts";

test("numbers the request, asks the manager and tells them", async () => {
  const app = await mount();
  const { id, num } = await sent(app);
  expect(num).toBe("PUR-1");
  const { request } = await app.as(people.lea).run(getRequest, { id });
  expect(request).toMatchObject({ status: "waiting", waitingIds: ["ines"], amount: 1200 });
  // Friday: the working day to answer ends on Monday.
  expect(request.dueAt).toEqual(new Date("2027-01-04T09:00:00Z"));
  await app.clock.advance("1s");
  expect(app.outbox.email.map((m) => m.to)).toEqual(["ines@moreau.test"]);
  // Behind the bell, the host tells the approval: the app does not say it twice.
  expect(app.outbox["in-app"].map((m) => [m.message, m.to])).toEqual([["approval", "ines"]]);
  expect(app.outbox["in-app"][0]!.content).toMatchObject({
    title: expect.stringMatching(/^Léa Martin: /),
    link: `/r/${id}`,
  });
  expect((await sent(app)).num).toBe("PUR-2");
});

test("says what is missing, and refuses when nobody can answer", async () => {
  const app = await mount();
  const lea = app.as(people.lea);
  await expect(
    lea.run(sendRequest, { type: "purchase", values: { title: "Saw", amount: "10" } }),
  ).rejects.toMatchObject({ code: "INVALID_INPUT", message: "Missing: Why." });
  await expect(sent(bare())).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
  expect(await app.rows(requests)).toEqual([]);
});

test("nobody is asked about their own request: Direction answers instead", async () => {
  const app = await mount();
  const values = { title: "Chair", amount: "90", why: "Back pain" };
  const { id } = await app.as(people.ines).run(sendRequest, { type: "purchase", values });
  const { request } = await app.as(people.ines).run(getRequest, { id });
  expect(request.waitingIds).toEqual(["camille"]);
});

test("keeps the rules it was sent with", async () => {
  const app = await mount();
  const { id } = await sent(app);
  const direct = { id: "x", who: "it" as const, when: null, mode: "one" as const };
  await app.run(saveType, { id: "purchase", rules: [direct] });
  await app.as(people.ines).run(decideRequest, { id, approved: true });
  expect((await app.run(getRequest, { id })).request.waitingIds).toEqual(["sofia"]);
});

test("a closed type takes no new request, a stranger's file is refused", async () => {
  const app = await mount();
  const lea = app.as(people.lea);
  await expect(
    lea.run(sendRequest, { type: "contract", values: { title: "Lease", why: "New depot" } }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(
    lea.run(sendRequest, {
      type: "other",
      values: { title: "A", why: "B" },
      files: [{ key: "up/tom/fl_1", name: "Pay.pdf", size: 3 }],
    }),
  ).rejects.toMatchObject({ code: "INVALID_INPUT" });
});
