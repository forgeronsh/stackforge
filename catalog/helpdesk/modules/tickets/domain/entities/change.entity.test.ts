import { expect, test } from "vitest";

import { Change } from "./change.entity.ts";
import type { TicketRow } from "./ticket.entity.ts";

test("a ticket changed again since is overtaken", () => {
  const ticket = (id: string, rev: number) => ({ id, rev }) as TicketRow;
  const change = {
    id: "ch_1",
    personId: "p_ada",
    at: new Date(0),
    before: [ticket("tk_1", 4), ticket("tk_2", 0)],
    messageIds: [],
    moved: [],
  };
  expect(Change.overtaken(change, [ticket("tk_1", 5), ticket("tk_2", 1)])).toEqual([]);
  expect(Change.overtaken(change, [ticket("tk_1", 6), ticket("tk_2", 1)])).toEqual([
    ticket("tk_1", 6),
  ]);
});
