import { expect, test } from "vitest";

import { mount } from "../../../test-app.ts";
import { listMarketplace } from "../queries/list-marketplace.query.ts";
import { installApp } from "./install-app.action.ts";
import { requestApp } from "./request-app.action.ts";

test("an admin installs a Forgeron app, and the requests for it are answered", async () => {
  const { camille, jules } = mount();
  await jules.run(requestApp, { app: "forgeron.tasks", note: "For my team" });
  expect(await camille.run(installApp, { app: "forgeron.tasks" })).toEqual({ version: "0.1.0" });
  const after = await camille.run(listMarketplace, {});
  expect(after.apps[0]?.installed).toBe(true);
  expect(after.requests).toEqual([]);
});

test("a member cannot install", async () => {
  const { jules } = mount();
  await expect(jules.run(installApp, { app: "forgeron.tasks" })).rejects.toThrow(
    /needs the access/,
  );
});
