import { expect, test } from "vitest";

import { describe, partsOf, withMentions, type Names } from "./activity.ts";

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

test("a mention stands apart from the text around it", () => {
  expect(partsOf("Ask [Bob](person:p_bob) first")).toEqual([
    { text: "Ask ", mention: false },
    { text: "@Bob", mention: true },
    { text: " first", mention: false },
  ]);
  expect(partsOf("No one")).toEqual([{ text: "No one", mention: false }]);
});

test("a name typed after @ becomes a mention, the longest one first", () => {
  const people = [
    { id: "p1", name: "Ana" },
    { id: "p2", name: "Ana Silva" },
  ];
  expect(withMentions("Ask @Ana Silva, then @Ana.", people)).toBe(
    "Ask [Ana Silva](person:p2), then [Ana](person:p1).",
  );
  expect(withMentions("@Anabelle or a@b.io", people)).toBe("@Anabelle or a@b.io");
});
