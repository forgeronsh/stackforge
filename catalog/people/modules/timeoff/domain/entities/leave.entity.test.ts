import { expect, test } from "vitest";

import { costOf, Leave, type LeaveRow } from "./leave.entity.ts";

const leave = (values: Partial<LeaveRow> = {}): LeaveRow =>
  Leave.create({
    id: "lv_1",
    personId: "pe_1",
    kind: "paid",
    from: "2026-12-28",
    to: "2027-01-04",
    half: false,
    days: 5,
    state: "waiting",
    note: null,
    decidedBy: null,
    answer: null,
    certificateKey: null,
    before: null,
    cancelledAt: null,
    ...values,
  });

test("weekends and public holidays cost nothing", () => {
  expect(costOf("2026-12-28", "2027-01-04", false, "france")).toBe(5);
  expect(costOf("2026-12-28", "2026-12-28", true, "france")).toBe(0.5);
  expect(costOf("2026-12-26", "2026-12-27", false, "france")).toBe(0);
});

test("a leave across two months counts in each", () => {
  expect(Leave.within(leave(), "2026-12-01", "2026-12-31", "france")).toBe(4);
  expect(Leave.within(leave(), "2027-01-01", "2027-01-31", "france")).toBe(1);
  expect(Leave.within(leave(), "2027-02-01", "2027-02-28", "france")).toBe(0);
});

test("a cancelling is taken back for ten minutes", () => {
  const cancelledAt = new Date("2026-12-20T10:00:00Z");
  const row = leave({ state: "cancelled", before: "approved", cancelledAt });
  expect(Leave.holds(row)).toBe(false);
  expect(Leave.canRestore(row, new Date("2026-12-20T10:09:00Z"))).toBe(true);
  expect(Leave.canRestore(row, new Date("2026-12-20T10:10:00Z"))).toBe(false);
});
