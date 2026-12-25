import { expect, test } from "vitest";

import { Change, type ChangeRow } from "./change.entity.ts";

const change = (values: Partial<ChangeRow>): ChangeRow =>
  Change.create({
    id: "ch_1",
    personId: "pe_1",
    field: "title",
    to: "Senior",
    fromLabel: "Junior",
    toLabel: "Senior",
    on: "2027-01-01",
    state: "planned",
    ...values,
  });

test("a planned change is due on its day, and once", () => {
  expect(Change.isDue(change({}), "2026-12-31")).toBe(false);
  expect(Change.isDue(change({}), "2027-01-01")).toBe(true);
  expect(Change.isDue(change({ state: "applied" }), "2027-01-01")).toBe(false);
});

test("a new contract drops the end of the one before", () => {
  expect(Change.patch(change({ field: "contract", to: "permanent" }))).toEqual({
    contract: "permanent",
    contractEndOn: null,
  });
  expect(() => Change.patch(change({ field: "contract", to: "pirate" }))).toThrow(/option/);
  expect(Change.patch(change({ field: "managerId", to: null }))).toEqual({ managerId: null });
});
