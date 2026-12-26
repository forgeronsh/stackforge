import { expect, test } from "vitest";

import { bob, mount } from "../../../test-app.ts";
import { createCompany } from "../actions/create-company.action.ts";

test("the companies of a view, for the managers", async () => {
  const app = mount();
  await app.run(createCompany, { name: "Transalp", type: "Customer" });
  await app.run(createCompany, { name: "Girard", type: "Partner" });
  const filters = encodeURIComponent(JSON.stringify([{ field: "type", value: "Customer" }]));
  const file = await (await app.fetch(`/export/companies.csv?filters=${filters}`)).text();
  expect(file).toContain("Name,Website");
  expect(file).toContain("Transalp");
  expect(file).toContain("Ada Roy");
  expect(file).not.toContain("Girard");
  expect((await app.as(bob).fetch("/export/companies.csv")).status).toBe(403);
});
