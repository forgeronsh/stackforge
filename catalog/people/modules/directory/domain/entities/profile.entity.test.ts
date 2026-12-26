import { expect, test } from "vitest";

import { emptyProfile, Profile } from "./profile.entity.ts";

test("a birthday has no year", () => {
  const profile = emptyProfile("pe_1");
  expect(Profile.create({ ...profile, birthday: "12-19" }).birthday).toBe("12-19");
  expect(() => Profile.create({ ...profile, birthday: "1990-12-19" })).toThrow(/MM-DD/);
});
