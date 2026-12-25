import { expect, test } from "vitest";

import { company } from "../../../test-app.ts";
import { startJourney } from "./start-journey.action.ts";
import { listJourneys } from "../queries/list-journeys.query.ts";
import { removeStep } from "./remove-step.action.ts";

const departure = async () => {
  const mounted = await company();
  const { as, ids } = mounted;
  const { id } = await as.julie.run(startJourney, { on: "2027-01-29", personId: ids.tom });
  const steps = async () => (await as.julie.run(listJourneys, {}))[0]?.steps ?? [];
  return { ...mounted, id, steps };
};

test("HR takes a step off", async () => {
  const { as, steps } = await departure();
  const [first, ...rest] = await steps();
  await expect(as.lea.run(removeStep, { id: first!.id })).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  await as.julie.run(removeStep, { id: first!.id });
  expect(await steps()).toEqual(rest);
});
