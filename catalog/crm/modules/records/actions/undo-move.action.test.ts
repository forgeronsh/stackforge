import { expect, test } from "vitest";

import { withDeal } from "../../../test-app.ts";
import { deals } from "../data/tables/deals.table.ts";
import { getRecord } from "../queries/get-record.query.ts";
import { moveDeals } from "./move-deals.action.ts";
import { undoMove } from "./undo-move.action.ts";

test("a move taken back leaves no trace, a later one is kept", async () => {
  const { app, deal } = await withDeal();
  const [before] = await app.rows(deals);
  await app.clock.advance("3 days");
  const { entryIds } = await app.run(moveDeals, { ids: [deal.id], stageId: "stg_won" });
  expect(await app.run(undoMove, { entryIds })).toEqual({ undone: 1 });
  const [after] = await app.rows(deals);
  expect({ ...after, updatedAt: null }).toEqual({ ...before, updatedAt: null });
  const record = await app.run(getRecord, { on: { kind: "deal", id: deal.id } });
  expect(record!.entries.map((e) => e.kind)).toEqual(["new"]);

  const first = await app.run(moveDeals, { ids: [deal.id], stageId: "stg_visit" });
  await app.clock.advance("1 minutes");
  await app.run(moveDeals, { ids: [deal.id], stageId: "stg_won" });
  expect(await app.run(undoMove, first)).toEqual({ undone: 0 });
});
