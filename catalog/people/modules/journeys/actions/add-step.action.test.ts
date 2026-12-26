import { expect, test } from "vitest";

import { company } from "../../../test-app.ts";
import { startJourney } from "./start-journey.action.ts";
import { listJourneys } from "../queries/list-journeys.query.ts";
import { addStep } from "./add-step.action.ts";

const departure = async () => {
  const mounted = await company();
  const { as, ids } = mounted;
  const { id } = await as.julie.run(startJourney, { on: "2027-01-29", personId: ids.tom });
  const steps = async () => (await as.julie.run(listJourneys, {}))[0]?.steps ?? [];
  return { ...mounted, id, steps };
};

test("a step added comes last of its part", async () => {
  const { as, id, ids, steps } = await departure();
  const step = { journeyId: id, phase: 0, title: "Farewell lunch", due: "2027-01-28" };
  await as.julie.run(addStep, { ...step, ownerId: ids.lea });
  expect((await steps()).filter((s) => s.phase === 0).at(-1)).toMatchObject({
    title: "Farewell lunch",
    ownerId: ids.lea,
  });
  await expect(as.lea.run(addStep, step)).rejects.toMatchObject({ code: "FORBIDDEN" });
});
