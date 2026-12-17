import { expect, test } from "vitest";

import { mount } from "../../../test-app.ts";
import { putTeam } from "../../people/actions/put-team.action.ts";
import { listApps } from "../queries/list-apps.query.ts";
import { setAccess } from "./set-access.action.ts";

test("an admin gives a team a role of Notes", async () => {
  const { camille } = mount();
  await camille.run(putTeam, { name: "Sales" });
  await camille.run(setAccess, {
    app: "notes",
    subject: "team:sales",
    grant: { kind: "profile", profile: "manager" },
  });
  const [notes] = await camille.run(listApps, {});
  expect(notes?.profiles.map((p) => p.label)).toEqual(["Reader", "Writer", "Manager"]);
  expect(notes?.access).toContainEqual({
    subject: "team:sales",
    grant: { kind: "profile", profile: "manager" },
  });
});

test("a role Notes does not declare is refused", async () => {
  const { camille } = mount();
  await expect(
    camille.run(setAccess, {
      app: "notes",
      subject: "everyone",
      grant: { kind: "profile", profile: "owner" },
    }),
  ).rejects.toThrow(/no role `owner`/);
});
