import { expect, test } from "vitest";

import { mount } from "../../../test-app.ts";
import { listMarketplace } from "../queries/list-marketplace.query.ts";
import { requestApp } from "./request-app.action.ts";

test("a member asks for an app: they see their own request, the admin sees every one", async () => {
  const { camille, jules } = mount();
  const before = await jules.run(listMarketplace, {});
  expect(before.apps.map((a) => [a.app_id, a.installed, a.requested])).toEqual([
    ["forgeron.tasks", false, false],
  ]);
  expect(before.apps[0]?.permissions[0]?.permission).toBe("mcp.expose");
  await jules.run(requestApp, { app: "forgeron.tasks", note: "For my team" });
  expect((await jules.run(listMarketplace, {})).apps[0]?.requested).toBe(true);
  const seen = await camille.run(listMarketplace, {});
  expect(seen.requests.map((r) => [r.app_id, r.note])).toEqual([["forgeron.tasks", "For my team"]]);
});

test("asking twice for the same app is refused", async () => {
  const { jules } = mount();
  await jules.run(requestApp, { app: "forgeron.tasks" });
  await expect(jules.run(requestApp, { app: "forgeron.tasks" })).rejects.toThrow(/already asked/);
});
