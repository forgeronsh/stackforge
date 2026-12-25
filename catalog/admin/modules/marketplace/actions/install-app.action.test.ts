import { expect, test } from "vitest";

import { mount } from "../../../test-app.ts";
import { listApps } from "../../apps/queries/list-apps.query.ts";
import { putTeam } from "../../people/actions/put-team.action.ts";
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

test("an admin chooses who opens the new app: some teams, or the admins alone", async () => {
  const { camille } = mount();
  await camille.run(putTeam, { name: "Sales" });
  await camille.run(installApp, {
    app: "forgeron.tasks",
    open: { to: "teams", teams: ["sales"] },
  });
  const tasks = (await camille.run(listApps, {})).find((a) => a.app_id === "forgeron.tasks");
  const subjects = tasks?.access.filter((a) => a.grant.kind !== "none").map((a) => a.subject);
  expect(subjects).toContain("team:sales");
  expect(subjects).not.toContain("everyone");
});

test("an app installed for the admins opens to nobody else", async () => {
  const { camille } = mount();
  await camille.run(installApp, { app: "forgeron.tasks", open: { to: "admins" } });
  const tasks = (await camille.run(listApps, {})).find((a) => a.app_id === "forgeron.tasks");
  expect(
    tasks?.access.filter((a) => a.grant.kind !== "none" && a.subject !== "team:admin"),
  ).toEqual([]);
});
