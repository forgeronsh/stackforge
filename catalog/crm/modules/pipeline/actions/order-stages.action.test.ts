import { expect, test } from "vitest";

import { mount } from "../../../test-app.ts";
import { orderStages } from "./order-stages.action.ts";

const OPEN = ["stg_lead", "stg_qualified", "stg_visit", "stg_proposal", "stg_negotiation"];

test("puts the open stages in the order given, won and lost stay last", async () => {
  const stages = await mount().run(orderStages, { stageIds: [...OPEN].reverse() });
  expect(stages.map((s) => s.id)).toEqual([...[...OPEN].reverse(), "stg_won", "stg_lost"]);
});

test("refuses an order that forgets a stage", async () => {
  await expect(mount().run(orderStages, { stageIds: OPEN.slice(1) })).rejects.toMatchObject({
    code: "CONFLICT",
  });
});
