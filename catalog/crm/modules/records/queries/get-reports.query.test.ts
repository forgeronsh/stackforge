import { expect, test } from "vitest";

import { withDeal } from "../../../test-app.ts";
import { setTarget } from "../../pipeline/actions/set-target.action.ts";
import { createDeal } from "../actions/create-deal.action.ts";
import { moveDeals } from "../actions/move-deals.action.ts";
import { getReports } from "./get-reports.query.ts";

test("won by month against the target, expected by the odds, reasons of loss", async () => {
  const { app, company } = await withDeal();
  const add = (name: string, value: number, stageId?: string) =>
    app.run(createDeal, { name, companyId: company.id, value, ...(stageId ? { stageId } : {}) });
  await app.run(setTarget, { quarter: "2027-Q1", amount: 60000 });
  await add("One", 9000, "stg_won");
  const lost = await add("Two", 5);
  await app.run(moveDeals, { ids: [lost.id], stageId: "stg_lost", reason: "Price" });
  await app.clock.advance("40 days");
  await add("Three", 12000, "stg_won");
  const report = await app.run(getReports, {});
  expect(report.months).toEqual([
    { id: "2027-01", won: 9000, target: 20000 },
    { id: "2027-02", won: 12000, target: 20000 },
    { id: "2027-03", won: 0, target: 20000 },
  ]);
  expect(report).toMatchObject({
    won: { count: 2, value: 21000 },
    lost: 1,
    open: 1,
    expected: 3600,
    reasons: [{ reason: "Price", count: 1 }],
  });
  expect((await app.run(getReports, { range: "year" })).months).toHaveLength(12);
});
