import { expect, test } from "vitest";

import { bob, withDeal } from "../../../test-app.ts";
import { saveSettings } from "../../pipeline/actions/save-settings.action.ts";
import { getRecord } from "../queries/get-record.query.ts";
import { listDeals } from "../queries/list-deals.query.ts";
import { trashRecords } from "./trash-records.action.ts";

test("a company takes its people and its deals along", async () => {
  const { app, company, person } = await withDeal();
  await app.run(trashRecords, { kind: "companies", ids: [company.id] });
  expect((await app.run(listDeals, {})).rows).toEqual([]);
  expect(await app.run(getRecord, { on: { kind: "person", id: person.id } })).toBeNull();
});

test("someone deleted leaves their deals", async () => {
  const { app, person, deal } = await withDeal();
  await app.run(trashRecords, { kind: "people", ids: [person.id] });
  const record = await app.run(getRecord, { on: { kind: "deal", id: deal.id } });
  expect(record!.people).toEqual([]);
});

test("managers delete, everyone once the settings say so", async () => {
  const { app, deal } = await withDeal();
  const input = { kind: "deals" as const, ids: [deal.id] };
  await expect(app.as(bob).run(trashRecords, input)).rejects.toMatchObject({ code: "FORBIDDEN" });
  await app.run(saveSettings, { manage: "all" });
  expect(await app.as(bob).run(trashRecords, input)).toEqual({ trashed: 1 });
});
