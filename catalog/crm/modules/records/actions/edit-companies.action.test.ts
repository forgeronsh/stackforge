import { expect, test } from "vitest";

import { mount } from "../../../test-app.ts";
import { listCompanies } from "../queries/list-companies.query.ts";
import { createCompany } from "./create-company.action.ts";
import { defineField } from "./define-field.action.ts";
import { editCompanies } from "./edit-companies.action.ts";

test("gives several companies to someone, and fills an added field", async () => {
  const app = mount();
  const one = await app.run(createCompany, { name: "Duval" });
  const two = await app.run(createCompany, { name: "Peyrot" });
  const field = await app.run(defineField, { kind: "companies", label: "Ends", type: "date" });
  await app.run(editCompanies, { ids: [one.id, two.id], set: { ownerId: "p_bob" } });
  await app.run(editCompanies, { ids: [one.id], set: { custom: { [field.id]: "2027-03-31" } } });
  const { rows } = await app.run(listCompanies, { filters: [{ field: "owner", value: "p_bob" }] });
  expect(rows.map((c) => c.custom[field.id])).toEqual(["2027-03-31", undefined]);
});

test("the name is changed one company at a time", async () => {
  await expect(
    mount().run(editCompanies, { ids: ["a", "b"], set: { name: "Same" } }),
  ).rejects.toMatchObject({ code: "INVALID_INPUT" });
});
