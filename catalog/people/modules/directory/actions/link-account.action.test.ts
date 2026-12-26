import { expect, test } from "vitest";

import { company } from "../../../test-app.ts";
import { linkAccount } from "./link-account.action.ts";
import { managerOf } from "../queries/manager-of.query.ts";

test("the account of a manager gives them the rights over their teams", async () => {
  const { as, ids } = await company();
  await as.julie.run(linkAccount, { personId: ids.lea, memberId: null });
  expect(await as.tom.run(managerOf, { person: "tom" })).toEqual({ managers: ["camille"] });
  await as.julie.run(linkAccount, { personId: ids.lea, memberId: "lea" });
  expect(await as.tom.run(managerOf, { person: "tom" })).toEqual({ managers: ["lea", "camille"] });
});

test("an account is one person's", async () => {
  const { as, ids } = await company();
  const taken = as.julie.run(linkAccount, { personId: ids.tom, memberId: "lea" });
  await expect(taken).rejects.toMatchObject({ code: "CONFLICT" });
});
