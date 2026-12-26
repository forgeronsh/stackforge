import { expect, test } from "vitest";

import { mount } from "../../../test-app.ts";
import { getSignIn } from "../queries/get-sign-in.query.ts";
import { setSignIn } from "./set-sign-in.action.ts";

test("an admin turns Sign in with Forgeron off, a member can't", async () => {
  const { camille, jules } = mount();
  expect(await camille.run(getSignIn, {})).toEqual({ forgeron: true, company: null });
  await camille.run(setSignIn, { forgeron: false });
  expect(await camille.run(getSignIn, {})).toEqual({ forgeron: false, company: null });
  await expect(jules.run(setSignIn, { forgeron: true })).rejects.toThrow(/admin/);
});
