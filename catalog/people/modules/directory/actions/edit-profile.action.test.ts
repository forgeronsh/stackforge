import { expect, test } from "vitest";

import { company } from "../../../test-app.ts";
import { editProfile } from "./edit-profile.action.ts";
import { overview } from "../queries/overview.query.ts";

test("one writes one's own profile, HR any", async () => {
  const { as, ids } = await company();
  await as.tom.run(editProfile, { personId: ids.tom, skills: ["Spanish"], birthday: "03-14" });
  await as.julie.run(editProfile, { personId: ids.tom, phone: "+33 6 00 00 00 00" });
  await expect(
    as.lea.run(editProfile, { personId: ids.tom, about: "Hacked" }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  const { people } = await as.camille.run(overview, {});
  expect(people.find((p) => p.id === ids.tom)).toMatchObject({
    skills: ["Spanish"],
    birthday: "03-14",
    phone: "+33 6 00 00 00 00",
    about: "",
  });
});
