import { expect, test } from "vitest";

import { company } from "../../../test-app.ts";
import { addMembers } from "./add-members.action.ts";
import { linkAccount } from "./link-account.action.ts";
import { freeAccounts } from "../queries/free-accounts.query.ts";
import { overview } from "../queries/overview.query.ts";

test("the members of the Organization come in one go, once", async () => {
  const { as, ids } = await company();
  await as.julie.run(linkAccount, { personId: ids.tom, memberId: null });
  expect(await as.julie.run(freeAccounts, {})).toEqual([{ id: "tom", name: "Tom Garnier" }]);
  expect(await as.julie.run(addMembers, {})).toEqual({ added: 1 });
  expect(await as.julie.run(addMembers, {})).toEqual({ added: 0 });
  const { me, people } = await as.tom.run(overview, {});
  expect(people.find((p) => p.id === me)).toMatchObject({ name: "Tom Garnier", title: "" });
});
