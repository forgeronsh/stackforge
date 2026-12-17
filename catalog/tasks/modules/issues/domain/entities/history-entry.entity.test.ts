import { expect, test } from "vitest";

import { HistoryEntry } from "./history-entry.entity.ts";

test("a history entry says who, when, what kind and which fields", () => {
  const entry = HistoryEntry.create({
    id: "ih_1",
    issueId: "is_1",
    actorId: "p_ada",
    at: new Date("2027-01-01T09:00:00Z"),
    kind: "updated",
    changes: [{ field: "priority", from: 3, to: 1 }],
  });
  expect(entry.changes).toEqual([{ field: "priority", from: 3, to: 1 }]);
  expect(() => HistoryEntry.create({ ...entry, kind: "nope" as never })).toThrow(
    /Invalid option|expected one of/,
  );
});
