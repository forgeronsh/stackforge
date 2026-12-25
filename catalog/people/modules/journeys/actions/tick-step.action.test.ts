import { expect, test } from "vitest";

import { company } from "../../../test-app.ts";
import { startJourney } from "./start-journey.action.ts";
import { listJourneys } from "../queries/list-journeys.query.ts";
import { tickStep } from "./tick-step.action.ts";

const departure = async () => {
  const mounted = await company();
  const { as, ids } = mounted;
  const { id } = await as.julie.run(startJourney, { on: "2027-01-29", personId: ids.tom });
  const steps = async () => (await as.julie.run(listJourneys, {}))[0]?.steps ?? [];
  return { ...mounted, id, steps };
};

test("who does a step ticks it, and a manager any step of their team", async () => {
  const { as, steps } = await departure();
  const [own, manager, hr] = await steps();
  await as.tom.run(tickStep, { id: own!.id, done: true });
  await as.lea.run(tickStep, { id: manager!.id, done: true });
  await as.lea.run(tickStep, { id: hr!.id, done: true });
  expect((await steps()).filter((s) => s.done)).toHaveLength(3);
  await as.tom.run(tickStep, { id: own!.id, done: false });
  expect((await steps()).filter((s) => s.done)).toHaveLength(2);
  await expect(as.tom.run(tickStep, { id: hr!.id, done: false })).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
});
