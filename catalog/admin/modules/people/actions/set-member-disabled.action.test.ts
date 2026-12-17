import { expect, test } from "vitest";

import { JULES, mount } from "../../../test-app.ts";
import { setMemberDisabled } from "./set-member-disabled.action.ts";

test("an admin turns a person off and back on", async () => {
  const { camille, org } = mount();
  await camille.run(setMemberDisabled, { person: JULES, disabled: true });
  expect(org.people.get(JULES)?.disabled).toBe(true);
  await camille.run(setMemberDisabled, { person: JULES, disabled: false });
  expect(org.people.get(JULES)?.disabled).toBe(false);
});
