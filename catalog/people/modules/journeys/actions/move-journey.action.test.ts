import { expect, test } from "vitest";

import { company } from "../../../test-app.ts";
import { startJourney } from "./start-journey.action.ts";
import { listJourneys } from "../queries/list-journeys.query.ts";
import { moveJourney } from "./move-journey.action.ts";
import { tickStep } from "./tick-step.action.ts";
import { overview } from "../../directory/queries/overview.query.ts";

const departure = async () => {
  const mounted = await company();
  const { as, ids } = mounted;
  const { id } = await as.julie.run(startJourney, { on: "2027-01-29", personId: ids.tom });
  const steps = async () => (await as.julie.run(listJourneys, {}))[0]?.steps ?? [];
  return { ...mounted, id, steps };
};

test("the steps left move with the day", async () => {
  const { as, id, ids, steps } = await departure();
  const [done, next] = await steps();
  await as.julie.run(tickStep, { id: done!.id, done: true });
  await as.julie.run(moveJourney, { id, on: "2027-02-05" });
  const after = await steps();
  expect(after[0]!.due).toBe(done!.due);
  expect([next!.due, after[1]!.due]).toEqual(["2027-01-22", "2027-01-29"]);
  const { people } = await as.tom.run(overview, {});
  expect(people.find((p) => p.id === ids.tom)?.leaveOn).toBe("2027-02-05");
});
