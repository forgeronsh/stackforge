import { expect, test } from "vitest";

import { company } from "../../../test-app.ts";
import { startJourney } from "./start-journey.action.ts";
import { listJourneys } from "../queries/list-journeys.query.ts";
import { cancelJourney } from "./cancel-journey.action.ts";
import { overview } from "../../directory/queries/overview.query.ts";

const departure = async () => {
  const mounted = await company();
  const { as, ids } = mounted;
  const { id } = await as.julie.run(startJourney, { on: "2027-01-29", personId: ids.tom });
  const steps = async () => (await as.julie.run(listJourneys, {}))[0]?.steps ?? [];
  return { ...mounted, id, steps };
};

test("a departure cancelled leaves the person where they are", async () => {
  const { as, id, ids, steps } = await departure();
  const leaveOn = async () =>
    (await as.tom.run(overview, {})).people.find((p) => p.id === ids.tom)?.leaveOn;
  await as.julie.run(cancelJourney, { id });
  expect(await leaveOn()).toBeNull();
  expect(await steps()).toEqual([]);
  await as.julie.run(cancelJourney, { id, undo: true });
  expect(await leaveOn()).toBe("2027-01-29");
  expect(await steps()).toHaveLength(8);
});

test("an arrival cancelled takes the person out of the directory", async () => {
  const { as } = await company();
  const newcomer = { name: "Nina Faure", title: "Developer" };
  const { id } = await as.julie.run(startJourney, { on: "2027-02-01", newcomer });
  const names = async () => (await as.tom.run(overview, {})).people.map((p) => p.name);
  await as.julie.run(cancelJourney, { id });
  expect(await names()).not.toContain("Nina Faure");
  await as.julie.run(cancelJourney, { id, undo: true });
  expect(await names()).toContain("Nina Faure");
});
