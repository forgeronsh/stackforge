import { expect, test } from "vitest";

import { withDeal } from "../../../test-app.ts";
import { getSetup } from "../../pipeline/queries/get-setup.query.ts";
import { listDeals } from "../queries/list-deals.query.ts";
import { removeStage } from "./remove-stage.action.ts";
import { restoreStage } from "./restore-stage.action.ts";

test("a stage comes back at its place, with its deals", async () => {
  const { app } = await withDeal();
  const { dealIds } = await app.run(removeStage, { stageId: "stg_lead" });
  await app.run(restoreStage, { stageId: "stg_lead", dealIds });
  expect((await app.run(getSetup, {})).stages[0]!.name).toBe("Lead");
  expect((await app.run(listDeals, {})).rows[0]!.stageId).toBe("stg_lead");
});
