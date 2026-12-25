import { expect, test } from "vitest";

import { Share } from "./share.entity.ts";

test("a share gives one of the three roles", () => {
  const share = { id: "sh_1", pageId: "pg_1", personId: "p_bob", role: "comment" as const };
  expect(Share.create(share)).toEqual(share);
  expect(Share.safeParse({ ...share, role: "owner" }).success).toBe(false);
});
