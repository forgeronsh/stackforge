import { expect, test } from "vitest";

import { mount } from "../../../test-app.ts";
import { createCompany } from "./create-company.action.ts";

test("adds a company, owned by who adds it, its website written one way", async () => {
  const company = await mount().run(createCompany, {
    name: "Transalp",
    website: "https://www.transalp.eu/",
  });
  expect(company).toMatchObject({ website: "transalp.eu", type: "Prospect", ownerId: "p_ada" });
});

test("no two companies share a website", async () => {
  const app = mount();
  await app.run(createCompany, { name: "Transalp", website: "transalp.eu" });
  await expect(
    app.run(createCompany, { name: "Transalp 2", website: "www.transalp.eu" }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
});
