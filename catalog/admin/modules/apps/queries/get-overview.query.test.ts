import { expect, test } from "vitest";

import { mount } from "../../../test-app.ts";
import { approveVersion } from "../actions/approve-version.action.ts";
import { getOverview } from "./get-overview.query.ts";

test("each app says which version waits and what it adds, until it is approved", async () => {
  const { camille } = mount();
  const [notes] = await camille.run(getOverview, {});
  expect(notes).toMatchObject({
    app: "notes",
    waiting: { version: "1.1.0", added: ["email.send"] },
  });
  await camille.run(approveVersion, { app: "notes" });
  expect((await camille.run(getOverview, {}))[0]?.waiting).toBeNull();
});

test("a member who is not an admin is refused", async () => {
  const { jules } = mount();
  await expect(jules.run(getOverview, {})).rejects.toThrow(/access level/);
});
