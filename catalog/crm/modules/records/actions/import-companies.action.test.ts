import { expect, test } from "vitest";

import { bob, mount } from "../../../test-app.ts";
import { listCompanies } from "../queries/list-companies.query.ts";
import { matchCompanies } from "../queries/match-companies.query.ts";
import { createCompany } from "./create-company.action.ts";
import { importCompanies } from "./import-companies.action.ts";

test("adds the new ones, updates those already there, and says what it refused", async () => {
  const app = mount();
  const known = await app.run(createCompany, {
    name: "Transalp",
    website: "transalp.eu",
    city: "Grenoble",
  });
  const rows = [
    { name: "Halte Studio", website: "halte.example", city: "Lyon" },
    { name: "Transalp SA", website: "https://transalp.eu", size: "51-200" as const },
    { name: "" },
  ];
  const result = await app.run(importCompanies, { rows });
  expect(result).toEqual({ created: 1, updated: 1, refused: [{ row: 2, reason: "No name" }] });
  const list = await app.run(listCompanies, {});
  expect(list.rows.map((c) => c.name)).toEqual(["Halte Studio", "Transalp SA"]);
  expect(list.rows.find((c) => c.id === known.id)).toMatchObject({
    city: "Grenoble",
    size: "51-200",
  });
});

test("a company added apart leaves the website to the first one", async () => {
  const app = mount();
  await app.run(createCompany, { name: "Transalp", website: "transalp.eu" });
  await app.run(importCompanies, {
    rows: [{ name: "Transalp Italia", website: "transalp.eu", apart: true }],
  });
  const { rows } = await app.run(listCompanies, {});
  expect(rows.map((c) => c.website)).toEqual(["transalp.eu", null]);
});

test("finds those already there by their website, or their name and city", async () => {
  const app = mount();
  await app.run(createCompany, { name: "Transalp", website: "transalp.eu", city: "Grenoble" });
  await app.run(createCompany, { name: "Vélo Rhône", city: "Lyon" });
  const rows = [
    { name: "New", website: "new.example", city: "" },
    { name: "TA", website: "www.transalp.eu", city: "" },
    { name: "Vélo Rhône", website: null, city: "lyon" },
    { name: "Vélo Rhône", website: null, city: "Paris" },
  ];
  expect(await app.run(matchCompanies, { rows })).toMatchObject([
    { row: 1, name: "Transalp", by: "website", value: "transalp.eu" },
    { row: 2, name: "Vélo Rhône", by: "name", value: "Lyon" },
  ]);
});

test("importing is for managers", async () => {
  await expect(
    mount()
      .as(bob)
      .run(importCompanies, { rows: [{ name: "A" }] }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
});
