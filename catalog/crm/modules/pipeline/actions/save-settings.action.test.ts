import { expect, test } from "vitest";

import { bob, mount } from "../../../test-app.ts";
import { getSetup } from "../queries/get-setup.query.ts";
import { saveSettings } from "./save-settings.action.ts";

test("changes what is given and keeps the rest", async () => {
  const app = mount();
  await app.run(saveSettings, { currency: "CHF" });
  await app.run(saveSettings, { reasons: ["Price", "Too far"] });
  expect((await app.run(getSetup, {})).settings).toMatchObject({
    currency: "CHF",
    reasons: ["Price", "Too far"],
    changeDeals: "all",
  });
});

test("a member cannot change the settings", async () => {
  await expect(mount().as(bob).run(saveSettings, { currency: "CHF" })).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
});
