import { expect, test } from "vitest";

import { withDeal } from "../../../test-app.ts";
import { findRecords } from "./find-records.query.ts";

test("finds deals, companies and people, a mistake allowed", async () => {
  const { app } = await withDeal();
  expect((await app.run(findRecords, { text: "alps" })).deals[0]).toMatchObject({
    name: "Alps route",
    company: { name: "Transalp" },
  });
  expect((await app.run(findRecords, { text: "tranzalp" })).companies).toHaveLength(1);
  expect((await app.run(findRecords, { text: "nadia" })).people[0]!.company.name).toBe("Transalp");
  const recent = await app.run(findRecords, {});
  expect([recent.deals, recent.companies, recent.people].map((r) => r.length)).toEqual([1, 1, 1]);
});
