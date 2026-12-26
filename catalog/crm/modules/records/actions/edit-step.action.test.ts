import { expect, test } from "vitest";

import { withDeal } from "../../../test-app.ts";
import { addStep } from "./add-step.action.ts";
import { editStep } from "./edit-step.action.ts";

test("puts a step off, or gives it to someone else", async () => {
  const { app, deal } = await withDeal();
  const step = await app.run(addStep, { on: { kind: "deal", id: deal.id }, title: "Call" });
  const set = { dueOn: "2027-01-08", ownerId: "p_bob" };
  expect(await app.run(editStep, { stepId: step.id, set })).toMatchObject(set);
});
