import { expect, test } from "vitest";

import { withDeal } from "../../../test-app.ts";
import { getRecord } from "../queries/get-record.query.ts";
import { listDeals } from "../queries/list-deals.query.ts";
import { createDeal } from "./create-deal.action.ts";
import { moveDeals } from "./move-deals.action.ts";

test("a move starts the days again and is written in the activity", async () => {
  const { app, deal } = await withDeal();
  await app.clock.advance("20 days");
  expect((await app.run(listDeals, {})).rows[0]).toMatchObject({ days: 20, stalled: true });
  const { entryIds } = await app.run(moveDeals, { ids: [deal.id], stageId: "stg_proposal" });
  expect(entryIds).toHaveLength(1);
  const record = await app.run(getRecord, { on: { kind: "deal", id: deal.id } });
  expect(record!.deal).toMatchObject({ days: 0, stalled: false, stageId: "stg_proposal" });
  expect(record!.entries[0]).toMatchObject({
    kind: "change",
    fromStage: "Lead",
    toStage: "Proposal",
    authorId: "p_ada",
  });
});

test("a deal is put above another one, or at the end", async () => {
  const { app, company, deal } = await withDeal();
  const add = (name: string) => app.run(createDeal, { name, companyId: company.id });
  const two = await add("Two");
  const three = await add("Three");
  const order = async () => (await app.run(listDeals, {})).rows.map((d) => d.name);
  expect(await order()).toEqual(["Three", "Two", "Alps route"]);
  await app.run(moveDeals, { ids: [deal.id], stageId: "stg_lead", beforeId: two.id });
  expect(await order()).toEqual(["Three", "Alps route", "Two"]);
  await app.run(moveDeals, { ids: [three.id], stageId: "stg_lead" });
  expect(await order()).toEqual(["Alps route", "Two", "Three"]);
});

test("a lost deal says why, a won one is closed today", async () => {
  const { app, deal } = await withDeal();
  const lost = { ids: [deal.id], stageId: "stg_lost" };
  await expect(app.run(moveDeals, lost)).rejects.toMatchObject({ code: "INVALID_INPUT" });
  await app.run(moveDeals, { ...lost, reason: "Price" });
  const read = async () => (await app.run(getRecord, { on: { kind: "deal", id: deal.id } }))!;
  expect((await read()).deal).toMatchObject({ reason: "Price", closedOn: "2027-01-01" });
  await app.run(moveDeals, { ids: [deal.id], stageId: "stg_won" });
  expect((await read()).deal).toMatchObject({ reason: null, closedOn: "2027-01-01" });
  expect((await read()).won).toBe(36000);
});
