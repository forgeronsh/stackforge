import { expect, test } from "vitest";

import { filterWords } from "./filter-words.ts";

const catalog = {
  teams: [{ id: "t1", name: "Operations" }],
  statuses: [],
  labels: [{ id: "l1", teamId: null, name: "Printer", color: "#95a2b3" }],
  projects: [],
} as unknown as Parameters<typeof filterWords>[1];
const people = { name: () => "Ada" };

test("says a filter in words, the team first", () => {
  expect(
    filterWords(
      { priorities: [1, 2], assigneeIds: ["me", "p1"], labelIds: ["l1"] },
      catalog,
      people,
      "t1",
    ),
  ).toBe("Operations, Urgent or High, Me or Ada, Printer");
});

test("an empty filter is every issue, and nearly all statuses say nothing", () => {
  expect(filterWords({}, catalog, people, null)).toBe("Every issue");
  const families = ["backlog", "unstarted", "started", "completed", "canceled"] as const;
  expect(filterWords({ families: [...families] }, catalog, people, null)).toBe("Every issue");
});
