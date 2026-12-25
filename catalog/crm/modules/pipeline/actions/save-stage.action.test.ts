import { expect, test } from "vitest";

import { bob, mount } from "../../../test-app.ts";
import { getSetup } from "../queries/get-setup.query.ts";
import { saveStage } from "./save-stage.action.ts";

const names = async (app: ReturnType<typeof mount>) =>
  (await app.run(getSetup, {})).stages.map((s) => s.name);

test("changes a default stage and keeps the others", async () => {
  const app = mount();
  await app.run(saveStage, { stageId: "stg_visit", name: "Site visit", odds: 45 });
  const { stages } = await app.run(getSetup, {});
  expect(stages).toHaveLength(7);
  expect(stages[2]).toMatchObject({ name: "Site visit", odds: 45, stall: 21 });
});

test("adds a stage before won and lost", async () => {
  const app = mount();
  await app.run(saveStage, { name: "Legal" });
  expect(await names(app)).toEqual([
    "Lead",
    "Qualified",
    "Meeting",
    "Proposal",
    "Negotiation",
    "Legal",
    "Won",
    "Lost",
  ]);
});

test("won and lost are fixed, and a member changes nothing", async () => {
  const app = mount();
  await expect(app.run(saveStage, { stageId: "stg_won", name: "Yes" })).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  await expect(app.as(bob).run(saveStage, { name: "Legal" })).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
});
