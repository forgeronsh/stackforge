import { expect, test } from "vitest";

import { Deal, placesBetween, type DealRow } from "./deal.entity.ts";

const deal: DealRow = {
  id: "de_1",
  name: "Alps route",
  companyId: "co_1",
  personIds: [],
  value: 36000,
  stageId: "stg_proposal",
  position: 0,
  ownerId: null,
  closeOn: "2027-02-02",
  source: "Referral",
  since: new Date("2027-01-01T09:00:00Z"),
  reason: null,
  closedOn: null,
};
const at = { now: new Date("2027-01-20T09:00:00Z"), today: "2027-01-20", position: 5 };

test("another stage starts the days again, and closes the deal at the end", () => {
  const won = Deal.enter(deal, { id: "stg_won", end: "won" }, { ...at, reason: "Price" });
  expect(won).toMatchObject({ since: at.now, closedOn: "2027-01-20", reason: null, position: 5 });
  const lost = Deal.enter(deal, { id: "stg_lost", end: "lost" }, { ...at, reason: "Price" });
  expect(lost).toMatchObject({ closedOn: "2027-01-20", reason: "Price" });
  const again = Deal.enter(
    { ...deal, ...lost },
    { id: "stg_lead", end: null },
    { ...at, reason: null },
  );
  expect(again).toMatchObject({ closedOn: null, reason: null });
});

test("another place in the same stage keeps the days", () => {
  const same = Deal.enter(deal, { id: "stg_proposal", end: null }, { ...at, reason: null });
  expect(same).toEqual({ ...Deal.place(deal), position: 5 });
});

test("finds room above, below and between", () => {
  expect(placesBetween(null, null, 1)).toEqual([1024]);
  expect(placesBetween(10, 20, 1)).toEqual([15]);
  const [a, b] = placesBetween(null, 100, 2) as [number, number];
  expect(a < b && b < 100).toBe(true);
  expect(placesBetween(100, null, 2).every((p) => p > 100)).toBe(true);
});
