import { expect, test } from "vitest";

import { company } from "../../../test-app.ts";
import { saveChecklist } from "./save-checklist.action.ts";
import { listChecklists } from "../queries/list-checklists.query.ts";
import { startJourney } from "./start-journey.action.ts";
import { listJourneys } from "../queries/list-journeys.query.ts";

test("HR changes a checklist, and the next arrival follows it", async () => {
  const { as, ids } = await company();
  const steps = [{ title: "Choose a bike", phase: 0, owner: ids.tom, days: -3 }];
  const saved = { id: "arrival", name: "Depot", kind: "arrival", steps } as const;
  await as.julie.run(saveChecklist, saved);
  await as.julie.run(saveChecklist, { ...saved, name: "Depot, Lyon" });
  await as.julie.run(saveChecklist, { name: "Office", kind: "arrival", steps });
  const names = (await as.julie.run(listChecklists, {})).map((c) => c.name);
  expect(names).toEqual(["Leaver", "Depot, Lyon", "Office"]);
  const newcomer = { name: "Nina Faure", title: "Driver" };
  await as.julie.run(startJourney, { on: "2027-02-01", newcomer, checklistId: "arrival" });
  expect((await as.tom.run(listJourneys, {}))[0]!.steps).toMatchObject([
    { title: "Choose a bike", due: "2027-01-29", ownerId: ids.tom },
  ]);
  await expect(as.lea.run(saveChecklist, saved)).rejects.toMatchObject({ code: "FORBIDDEN" });
});
