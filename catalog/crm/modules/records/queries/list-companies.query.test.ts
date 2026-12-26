import { expect, test } from "vitest";

import { withDeal } from "../../../test-app.ts";
import { createCompany } from "../actions/create-company.action.ts";
import { createDeal } from "../actions/create-deal.action.ts";
import { listCompanies } from "./list-companies.query.ts";

test("sorts, counts, and sums the open deals", async () => {
  const { app, company } = await withDeal();
  await app.run(createDeal, { name: "Won", companyId: company.id, value: 5, stageId: "stg_won" });
  await app.run(createCompany, { name: "école", city: "Lyon", type: "Customer" });
  const all = await app.run(listCompanies, { sort: "name" });
  expect(all.rows.map((c) => [c.name, c.open])).toEqual([
    ["école", 0],
    ["Transalp", 36000],
  ]);
  expect(all).toMatchObject({ total: 2, open: 36000, cities: ["Lyon"] });
  const customers = await app.run(listCompanies, {
    filters: [{ field: "type", value: "Customer" }],
    limit: 1,
  });
  expect(customers).toMatchObject({ total: 1, open: 0 });
});
