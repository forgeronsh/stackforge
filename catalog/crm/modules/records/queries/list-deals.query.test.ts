import { expect, test } from "vitest";

import type { FilterValue } from "../../../shared/domain/filters.ts";
import { withDeal } from "../../../test-app.ts";
import { createDeal } from "../actions/create-deal.action.ts";
import { moveDeals } from "../actions/move-deals.action.ts";
import { listDeals } from "./list-deals.query.ts";

test("the filters add up, and the values of one field are alternatives", async () => {
  const { app, company, deal } = await withDeal();
  const companyId = company.id;
  await app.run(createDeal, { name: "Late", companyId, closeOn: "2026-12-20", ownerId: null });
  await app.run(createDeal, { name: "Soon", companyId, closeOn: "2027-01-20", source: "Website" });
  await app.run(createDeal, { name: "Next", companyId, closeOn: "2027-02-20" });
  const names = async (...filters: FilterValue[]) =>
    (await app.run(listDeals, { filters })).rows.map((d) => d.name).sort();
  expect(await names({ field: "owner", value: "none" })).toEqual(["Late"]);
  expect(
    await names({ field: "owner", value: "none" }, { field: "owner", value: "p_ada" }),
  ).toHaveLength(4);
  expect(await names({ field: "close", value: "late" })).toEqual(["Late"]);
  expect(await names({ field: "close", value: "month" })).toEqual(["Soon"]);
  expect(await names({ field: "close", value: "next" }, { field: "close", value: "none" })).toEqual(
    ["Alps route", "Next"],
  );
  expect(
    await names({ field: "source", value: "Website" }, { field: "close", value: "late" }),
  ).toEqual([]);
  await app.clock.advance("10 days");
  await app.run(moveDeals, { ids: [deal.id], stageId: "stg_visit" });
  await app.clock.advance("6 days");
  expect(await names({ field: "activity", value: "stalled" })).toEqual(["Late", "Next", "Soon"]);
  expect(await names({ field: "activity", value: "moving" })).toEqual(["Alps route"]);
});

test("a closed deal leaves the board after 90 days, unless its stage is asked", async () => {
  const { app, deal } = await withDeal();
  await app.run(moveDeals, { ids: [deal.id], stageId: "stg_won" });
  expect((await app.run(listDeals, {})).rows).toHaveLength(1);
  app.clock.jump("100 days");
  expect((await app.run(listDeals, {})).rows).toHaveLength(0);
  const filters: FilterValue[] = [{ field: "stage", value: "stg_won" }];
  expect((await app.run(listDeals, { filters })).rows).toHaveLength(1);
});
