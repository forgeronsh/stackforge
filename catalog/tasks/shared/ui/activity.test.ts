import { expect, test } from "vitest";

import { describe, readable, type Names } from "./activity.ts";

const names: Names = {
  person: () => "Ada",
  status: (id) => ({ s1: "Todo", s2: "Done" })[id],
  label: (id) => ({ l1: "Bug", l2: "Depot" })[id],
  project: () => undefined,
  cycle: () => "Cycle 3",
  milestone: () => undefined,
};
const said = (field: string, from: unknown, to: unknown) =>
  describe({ kind: "updated", changes: [{ field, from, to }] }, names);

test("changes read as sentences, with names", () => {
  expect(said("statusId", "s1", "s2")).toBe("changed the status from Todo to Done");
  expect(said("assigneeId", null, "p")).toBe("assigned it to Ada");
  expect(said("labelIds", ["l1"], ["l2"])).toBe("added Depot and removed Bug");
  expect(said("cycleId", "c", null)).toBe("removed the cycle Cycle 3");
  expect(describe({ kind: "created", changes: [] }, names)).toBe("created the issue");
});

test("an id with no name left never shows", () => {
  expect(said("projectId", null, "pr_1")).toBe("changed the project");
});

test("a mention shows the name", () => {
  expect(readable("Ask [Bob](person:p_bob) first")).toBe("Ask @Bob first");
});
