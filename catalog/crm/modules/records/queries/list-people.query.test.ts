import { expect, test } from "vitest";

import { withDeal } from "../../../test-app.ts";
import { createPerson } from "../actions/create-person.action.ts";
import { listPeople } from "./list-people.query.ts";

test("people with their company, those who decide apart", async () => {
  const { app, company } = await withDeal();
  await app.run(createPerson, { name: "Marc", companyId: company.id, decides: true });
  const all = await app.run(listPeople, {});
  expect(all.rows.map((p) => [p.name, p.company.name])).toEqual([
    ["Marc", "Transalp"],
    ["Nadia Roche", "Transalp"],
  ]);
  expect(all.companies).toEqual([{ id: company.id, name: "Transalp" }]);
  const { rows } = await app.run(listPeople, { filters: [{ field: "decides", value: "yes" }] });
  expect(rows.map((p) => p.name)).toEqual(["Marc"]);
});
