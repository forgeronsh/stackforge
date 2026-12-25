import { expect, test } from "vitest";

import { withDeal } from "../../../test-app.ts";
import { getRecord } from "../queries/get-record.query.ts";
import { addStep } from "./add-step.action.ts";
import { finishStep } from "./finish-step.action.ts";

test("a call done is written in the activity, dates the last exchange, and can be taken back", async () => {
  const { app, deal, person } = await withDeal();
  const on = { kind: "deal" as const, id: deal.id };
  const step = await app.run(addStep, { on, title: "Call Nadia", kind: "call" });
  await app.run(finishStep, { stepId: step.id });
  const done = (await app.run(getRecord, { on }))!;
  expect(done.steps).toEqual([]);
  expect(done.entries.map((e) => [e.kind, e.title])).toContainEqual(["call", "Call Nadia"]);
  expect(done.company.lastAt).toEqual(new Date("2027-01-01T09:00:00Z"));
  expect(done.people.find((p) => p.id === person.id)!.lastAt).not.toBeNull();

  await app.run(finishStep, { stepId: step.id, done: false });
  const again = (await app.run(getRecord, { on }))!;
  expect(again.steps).toHaveLength(1);
  expect(again.entries.map((e) => e.kind)).toEqual(["new"]);
  expect(again.company.lastAt).toBeNull();
});
