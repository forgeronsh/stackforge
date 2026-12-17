import { expect, test } from "vitest";

import { Relation } from "./relation.entity.ts";

const blocks = Relation.create({
  id: "blocks:is_1:is_2",
  kind: "blocks",
  fromId: "is_1",
  toId: "is_2",
});

test("one relation per pair and kind; related goes both ways", () => {
  expect(Relation.idOf(blocks, "related", "is_2", "is_1")).toBe("related:is_1:is_2");
  expect(Relation.idOf(blocks, "blocks", "is_2", "is_1")).toBe("blocks:is_2:is_1");
});

test("seen from each side", () => {
  expect(Relation.seenFrom(blocks, "is_1")).toEqual({ kind: "blocks", otherId: "is_2" });
  expect(Relation.seenFrom(blocks, "is_2")).toEqual({ kind: "blockedBy", otherId: "is_1" });
  const duplicate = { ...blocks, kind: "duplicate" as const };
  expect(Relation.seenFrom(duplicate, "is_1")).toEqual({ kind: "duplicateOf", otherId: "is_2" });
});
