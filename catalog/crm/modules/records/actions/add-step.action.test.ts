import { expect, test } from "vitest";

import { withDeal } from "../../../test-app.ts";
import { getRecord } from "../queries/get-record.query.ts";
import { addStep } from "./add-step.action.ts";

test("a step belongs to what it is planned on, and shows there only", async () => {
  const { app, company, deal, person } = await withDeal();
  const on = { kind: "deal" as const, id: deal.id };
  const step = await app.run(addStep, { on, title: "Call Nadia", kind: "call" });
  expect(step).toMatchObject({ companyId: company.id, dealId: deal.id, ownerId: "p_ada" });
  await app.run(addStep, { on: { kind: "person", id: person.id }, title: "Send a card" });
  await app.run(addStep, { on: { kind: "company", id: company.id }, title: "Visit" });
  const steps = async (kind: "deal" | "person" | "company", id: string) =>
    (await app.run(getRecord, { on: { kind, id } }))!.steps.map((s) => s.title);
  expect(await steps("deal", deal.id)).toEqual(["Call Nadia"]);
  expect(await steps("person", person.id)).toEqual(["Send a card"]);
  expect(await steps("company", company.id)).toEqual(["Visit"]);
});
