import { expect, test } from "vitest";

import { withDeal } from "../../../test-app.ts";
import { getRecord } from "../queries/get-record.query.ts";
import { restoreRecords } from "./restore-records.action.ts";
import { trashRecords } from "./trash-records.action.ts";

test("a company comes back with its deals, its people and their activity", async () => {
  const { app, company, deal } = await withDeal();
  const read = () => app.run(getRecord, { on: { kind: "deal", id: deal.id } });
  const before = await read();
  await app.run(trashRecords, { kind: "companies", ids: [company.id] });
  await app.run(restoreRecords, { kind: "companies", ids: [company.id] });
  expect(await read()).toEqual(before);
});
