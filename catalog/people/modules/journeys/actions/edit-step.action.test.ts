import { expect, test } from "vitest";

import { company } from "../../../test-app.ts";
import { startJourney } from "./start-journey.action.ts";
import { listJourneys } from "../queries/list-journeys.query.ts";
import { editStep } from "./edit-step.action.ts";

const departure = async () => {
  const mounted = await company();
  const { as, ids } = mounted;
  const { id } = await as.julie.run(startJourney, { on: "2027-01-29", personId: ids.tom });
  const steps = async () => (await as.julie.run(listJourneys, {}))[0]?.steps ?? [];
  return { ...mounted, id, steps };
};

test("HR gives a step to someone else", async () => {
  const { as, ids, steps } = await departure();
  const { id } = (await steps())[0]!;
  await as.julie.run(editStep, { id, ownerId: ids.camille, due: "2027-01-20" });
  expect((await steps())[0]).toMatchObject({ ownerId: ids.camille, due: "2027-01-20" });
  await expect(as.lea.run(editStep, { id, ownerId: null })).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
});
