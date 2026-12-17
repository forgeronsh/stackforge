import { expect, test } from "vitest";

import { Favorite } from "./favorite.entity.ts";

const pin = Favorite.create({
  id: "p_ada:view:vw_1",
  personId: "p_ada",
  kind: "view",
  targetId: "vw_1",
  sortOrder: 0,
});

test("a favorite goes between its neighbours, or after the last one", () => {
  expect(Favorite.placeBetween(pin, 1024, 2048).sortOrder).toBe(1536);
  expect(Favorite.placeBetween(pin, 2048, null).sortOrder).toBe(3072);
  expect(Favorite.placeBetween(pin, null, 1024).sortOrder).toBe(0);
  expect(() => Favorite.parse({ ...pin, kind: "comment" })).toThrow(/Invalid option/);
});
