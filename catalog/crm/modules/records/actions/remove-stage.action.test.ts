import { expect, test } from "vitest";

import { withDeal } from "../../../test-app.ts";
import { getSetup } from "../../pipeline/queries/get-setup.query.ts";
import { listDeals } from "../queries/list-deals.query.ts";
import { removeStage } from "./remove-stage.action.ts";

test("the deals of a stage deleted go to the one beside it", async () => {
  const { app, deal } = await withDeal();
  const removed = await app.run(removeStage, { stageId: "stg_lead" });
  expect(removed).toEqual({ stage: "Lead", to: "Qualified", dealIds: [deal.id] });
  expect((await app.run(getSetup, {})).stages[0]!.name).toBe("Qualified");
  expect((await app.run(listDeals, {})).rows[0]!.stageId).toBe("stg_qualified");
  await expect(app.run(removeStage, { stageId: "stg_won" })).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
});
