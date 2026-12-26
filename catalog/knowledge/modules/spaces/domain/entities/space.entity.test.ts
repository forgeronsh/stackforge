import { expect, test } from "vitest";

import { Space } from "./space.entity.ts";

const space = Space.create({
  id: "sp_1",
  name: "Operations",
  stamp: "blocs",
  description: "",
  ownerId: "p_ada",
  approval: true,
  verifyMonths: 6,
});

test("with a second opinion, only the owner publishes without asking", () => {
  expect(Space.asksFirst(space, "p_bob")).toBe(true);
  expect(Space.asksFirst(space, "p_ada")).toBe(false);
  expect(Space.asksFirst({ ...space, approval: false }, "p_bob")).toBe(false);
});

test("a check lasts whole months, and stops at the end of a short one", () => {
  const until = (from: string) => Space.verifiedUntil(space, new Date(from)).toISOString();
  expect(until("2027-01-15T09:00:00Z")).toBe("2027-07-15T09:00:00.000Z");
  expect(until("2026-08-31T09:00:00Z")).toBe("2027-02-28T09:00:00.000Z");
});
