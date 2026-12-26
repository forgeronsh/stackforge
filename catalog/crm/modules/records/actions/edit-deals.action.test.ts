import { expect, test } from "vitest";

import { bob, withDeal } from "../../../test-app.ts";
import { saveSettings } from "../../pipeline/actions/save-settings.action.ts";
import { deals } from "../data/tables/deals.table.ts";
import { editDeals } from "./edit-deals.action.ts";

test("changes the value and the owner", async () => {
  const { app, deal } = await withDeal();
  await app.run(editDeals, { ids: [deal.id], set: { value: 40000, ownerId: "p_bob" } });
  expect((await app.rows(deals))[0]).toMatchObject({ value: 40000, ownerId: "p_bob" });
});

test("a member changes any deal, until the settings keep it to its owner", async () => {
  const { app, deal } = await withDeal();
  const change = { ids: [deal.id], set: { value: 1 } };
  await app.as(bob).run(editDeals, change);
  await app.run(saveSettings, { changeDeals: "owner" });
  await expect(app.as(bob).run(editDeals, change)).rejects.toMatchObject({ code: "FORBIDDEN" });
});
