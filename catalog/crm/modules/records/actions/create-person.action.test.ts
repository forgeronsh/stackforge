import { expect, test } from "vitest";

import { mount } from "../../../test-app.ts";
import { createCompany } from "./create-company.action.ts";
import { createPerson } from "./create-person.action.ts";

test("adds someone to a company that exists", async () => {
  const app = mount();
  const { id } = await app.run(createCompany, { name: "Mercier" });
  const paul = await app.run(createPerson, { name: "Paul", companyId: id, email: "P@Mercier.fr" });
  expect(paul).toMatchObject({ email: "p@mercier.fr", decides: false, lastAt: null });
  await expect(app.run(createPerson, { name: "Eve", companyId: "none" })).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
});
