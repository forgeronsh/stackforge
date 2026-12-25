import { expect, test } from "vitest";

import { addDays, dayOf } from "../../../shared/days.ts";
import { company } from "../../../test-app.ts";
import { startJourney } from "./start-journey.action.ts";
import { listJourneys } from "../queries/list-journeys.query.ts";
import { overview } from "../../directory/queries/overview.query.ts";

test("an arrival adds the person and gives the steps to who does them", async () => {
  const { app, as, team, ids } = await company();
  const nina = { name: "Nina Faure", title: "Developer", teamId: team.id, managerId: ids.lea };
  await as.julie.run(startJourney, { on: "2027-02-01", newcomer: nina });
  const { people } = await as.tom.run(overview, {});
  expect(people.find((p) => p.name === "Nina Faure")).toMatchObject({ startOn: "2027-02-01" });
  const [journey] = await as.julie.run(listJourneys, {});
  expect(journey).toMatchObject({ kind: "arrival", checklist: "Newcomer" });
  expect(journey!.steps).toHaveLength(12);
  expect(journey!.steps[0]).toMatchObject({ title: "Sign the contract", due: "2027-01-12" });
  expect(app.outbox["in-app"]).toMatchObject([
    { to: "lea", content: { title: "Nina Faure arrives: 6 steps for you" } },
  ]);
  expect((await as.lea.run(listJourneys, {}))[0]!.steps).toHaveLength(12);
  expect(await as.tom.run(listJourneys, {})).toEqual([]);
});

test("a departure sets the last day; the person sees only their steps", async () => {
  const { app, as, ids } = await company();
  const leave = { on: "2027-01-29", personId: ids.tom };
  await as.julie.run(startJourney, leave);
  await expect(as.julie.run(startJourney, leave)).rejects.toMatchObject({ code: "CONFLICT" });
  const [mine] = await as.tom.run(listJourneys, {});
  expect(mine!.steps.map((s) => s.title)).toEqual([
    "Write the handover page",
    "Return the laptop, the phone and the badge",
  ]);
  const leaveOn = async (who: keyof typeof as) =>
    (await as[who].run(overview, {})).people.find((p) => p.id === ids.tom)?.leaveOn;
  expect(await leaveOn("lea")).toBe("2027-01-29");
  await app.clock.advance("29 days");
  expect(await leaveOn("lea")).toBeUndefined();
});

test("it is one or the other, and HR's", async () => {
  const { as, ids } = await company();
  await expect(as.julie.run(startJourney, { on: "2027-02-01" })).rejects.toMatchObject({
    code: "CONFLICT",
  });
  const tom = { on: "2027-02-01", personId: ids.tom };
  await expect(as.lea.run(startJourney, tom)).rejects.toMatchObject({ code: "FORBIDDEN" });
});

test("steps prepared late are to do now, not overdue", async () => {
  const { app, as, ids } = await company();
  const today = dayOf(app.clock.now());
  await as.julie.run(startJourney, { on: addDays(today, 2), personId: ids.tom });
  const [journey] = await as.julie.run(listJourneys, {});
  expect(journey!.steps.map((s) => s.due).filter((due) => due < today)).toEqual([]);
});
