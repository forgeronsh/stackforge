import { expect, test } from "vitest";

import { companyDomain, Customer } from "./customer.entity.ts";

test("a company's address names it, a personal one does not", () => {
  expect(companyDomain("julien@Lyon-Logistique.example")).toBe("lyon-logistique.example");
  expect(companyDomain("julien@gmail.com")).toBeNull();
});

test("a domain is written without an address or a scheme", () => {
  const make = (domain: string | null) =>
    Customer.create({ id: "cu_1", name: "Transalp", type: "key", managerId: null, domain });
  expect(make("Transalp.example").domain).toBe("transalp.example");
  expect(() => make("https://transalp.example")).toThrow(/domain is written/);
});
