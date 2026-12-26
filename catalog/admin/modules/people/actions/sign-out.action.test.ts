import { expect, test } from "vitest";

import { CAMILLE, JULES, mount } from "../../../test-app.ts";
import { signOut } from "./sign-out.action.ts";

test("an admin signs a person out everywhere, a member nobody", async () => {
  const { camille, jules } = mount();
  expect(await camille.run(signOut, { person: JULES })).toEqual({ person: JULES });
  await expect(jules.run(signOut, { person: CAMILLE })).rejects.toThrow(/admin/);
});
