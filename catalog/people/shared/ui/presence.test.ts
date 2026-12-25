import { expect, test } from "vitest";

import { awayBetween, present, shortDay } from "./presence.ts";

const person = (id: string, startOn = "2020-01-01", leaveOn: string | null = null) => ({
  id,
  startOn,
  leaveOn,
});
const off = (personId: string, from: string, to: string, state = "approved", kind = "paid") => ({
  personId,
  from,
  to,
  state,
  kind,
});
const team = [person("a"), person("b"), person("c", "2027-01-04")];

test("a day at home, and someone who has not started, do not count as away", () => {
  const leaves = [
    off("a", "2026-12-21", "2026-12-22", "approved", "home"),
    off("b", "2026-12-22", "2026-12-22", "waiting"),
  ];
  expect(present(team, leaves, "2026-12-21")).toEqual({ here: 2, of: 2 });
  expect(present(team, leaves, "2026-12-22")).toEqual({ here: 1, of: 2 });
  expect(present(team, leaves, "2027-01-04")).toEqual({ here: 3, of: 3 });
  expect(awayBetween(team, leaves, "2026-12-01", "2026-12-31")).toEqual([]);
});

test("the day a team would be too few skips weekends and holidays", () => {
  const leaves = [off("b", "2026-12-25", "2026-12-28")];
  expect(shortDay(team, leaves, 2, "2026-12-24", "2026-12-30", "france")).toEqual({
    day: "2026-12-28",
    here: 1,
  });
  expect(shortDay(team, leaves, 1, "2026-12-24", "2026-12-30", "france")).toBeUndefined();
});
