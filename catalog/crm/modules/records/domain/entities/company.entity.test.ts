import { expect, test } from "vitest";

import { Company, websiteOf } from "./company.entity.ts";

test("one website is written one way", () => {
  expect(websiteOf(" https://www.Transalp.eu/ ")).toBe("transalp.eu");
  expect(websiteOf("transalp.eu/fr")).toBe("transalp.eu/fr");
  expect(websiteOf("  ")).toBeNull();
  expect(websiteOf(null)).toBeNull();
});

test("a company has a name", () => {
  const company = {
    id: "co_1",
    name: " Transalp ",
    website: null,
    what: "",
    city: "",
    type: "Customer" as const,
    size: null,
    ownerId: null,
    lastAt: null,
  };
  expect(Company.create(company).name).toBe("Transalp");
  expect(() => Company.create({ ...company, name: " " })).toThrow(/name/);
});
