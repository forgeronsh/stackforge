import { expect, test } from "vitest";

import { company } from "../../../test-app.ts";
import { ask } from "./ask.action.ts";
import { correct } from "./correct.action.ts";
import { saveRules } from "./save-rules.action.ts";
import { calendar } from "../queries/calendar.query.ts";
import { ofPerson } from "../queries/of-person.query.ts";

const week = { kind: "paid", from: "2027-01-11", to: "2027-01-15" } as const;
const span = { from: "2027-01-01", to: "2027-01-31" };

test("a request goes to the manager, and colleagues do not see it", async () => {
  const { app, as } = await company();
  const leave = await as.tom.run(ask, week);
  expect(leave).toMatchObject({ days: 5, state: "waiting" });
  expect(app.outbox["in-app"]).toMatchObject([
    { to: "lea", content: { title: "Tom Garnier asks for 5 days off" } },
  ]);
  const seen = async (who: keyof typeof as) => (await as[who].run(calendar, span)).leaves.length;
  expect([await seen("tom"), await seen("lea"), await seen("julie")]).toEqual([1, 1, 1]);
  const { app: other } = { app: app.as({ profile: "employee", id: "stranger" }) };
  expect((await other.run(calendar, span)).leaves).toEqual([]);
});

test("the dates must hold: a working day, in order, to come, and free", async () => {
  const { as } = await company();
  const refused = (from: string, to: string) =>
    expect(as.tom.run(ask, { kind: "paid", from, to })).rejects.toMatchObject({ code: "CONFLICT" });
  await refused("2027-01-09", "2027-01-10");
  await refused("2027-01-12", "2027-01-11");
  await refused("2026-12-28", "2026-12-28");
  await as.tom.run(ask, week);
  await refused("2027-01-15", "2027-01-18");
});

test("days that are counted run out", async () => {
  const { as, ids } = await company();
  await as.julie.run(saveRules, { counting: true });
  await as.julie.run(correct, { personId: ids.tom, kind: "paid", left: 6 });
  await as.tom.run(ask, week);
  expect((await as.tom.run(ofPerson, {})).left).toEqual({ paid: 1, rtt: 0 });
  const more = { kind: "paid", from: "2027-01-18", to: "2027-01-19" } as const;
  await expect(as.tom.run(ask, more)).rejects.toMatchObject({ code: "CONFLICT" });
  expect((await as.tom.run(ask, { ...more, to: more.from, half: true })).days).toBe(0.5);
  expect((await as.tom.run(ask, { ...more, from: more.to, kind: "family" })).days).toBe(1);
});

test("HR writes the time off of someone else, a manager does not", async () => {
  const { as, ids } = await company();
  const past = { ...week, from: "2026-12-21", to: "2026-12-22", personId: ids.tom };
  await expect(as.lea.run(ask, past)).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect((await as.julie.run(ask, past)).state).toBe("approved");
});
