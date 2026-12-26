import { expect, test } from "vitest";

import { bob, mount, withDeal } from "../../../test-app.ts";
import { setTarget } from "../../pipeline/actions/set-target.action.ts";
import { addStep } from "../actions/add-step.action.ts";
import { createDeal } from "../actions/create-deal.action.ts";
import { getToday } from "./get-today.query.ts";

test("my steps, what the quarter brought, and what is not moving", async () => {
  const { app, company, deal } = await withDeal();
  await app.run(setTarget, { quarter: "2027-Q1", amount: 60000 });
  await app.run(createDeal, { name: "Won", companyId: company.id, value: 9, stageId: "stg_won" });
  const on = { kind: "deal" as const, id: deal.id };
  await app.run(addStep, { on, title: "Later", dueOn: null });
  await app.run(addStep, { on, title: "First", dueOn: "2027-01-02" });
  await app.run(addStep, { on, title: "Bob's", ownerId: "p_bob" });
  await app.clock.advance("15 days");
  const today = await app.run(getToday, {});
  expect(today.steps.map((s) => s.title)).toEqual(["First", "Later"]);
  expect(today.steps[0]).toMatchObject({ deal: { name: "Alps route" } });
  expect(today).toMatchObject({ won: 9, target: 60000, stalledCount: 1, empty: false });
  expect((await app.as(bob).run(getToday, {})).steps.map((s) => s.title)).toEqual(["Bob's"]);
});

test("a new CRM is empty", async () => {
  expect(await mount().run(getToday, {})).toMatchObject({ empty: true, target: null, won: 0 });
});
