import { expect, test } from "vitest";

import { withDeal } from "../../../test-app.ts";
import { activity } from "../data/tables/activity.table.ts";
import { listDeals } from "../queries/list-deals.query.ts";
import { createDeal } from "./create-deal.action.ts";

test("opens a deal on top of the first stage, and writes it in the activity", async () => {
  const { app, company, deal } = await withDeal();
  expect(deal).toMatchObject({ stageId: "stg_lead", ownerId: "p_ada", closedOn: null });
  const next = await app.run(createDeal, { name: "Second truck", companyId: company.id });
  const { rows } = await app.run(listDeals, {});
  expect(rows.map((d) => d.name)).toEqual(["Second truck", "Alps route"]);
  expect((await app.rows(activity)).map((e) => [e["kind"], e["dealId"]])).toContainEqual([
    "new",
    next.id,
  ]);
});

test("a deal may be written down once won, never lost", async () => {
  const { app, company } = await withDeal();
  const input = { name: "Old deal", companyId: company.id };
  expect((await app.run(createDeal, { ...input, stageId: "stg_won" })).closedOn).toBe("2027-01-01");
  await expect(app.run(createDeal, { ...input, stageId: "stg_lost" })).rejects.toMatchObject({
    code: "INVALID_INPUT",
  });
});
