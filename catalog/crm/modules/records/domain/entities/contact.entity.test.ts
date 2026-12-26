import { expect, test } from "vitest";

import { Contact, emailOf } from "./contact.entity.ts";

test("an address is written one way, and must be one", () => {
  expect(emailOf(" Paul@Mercier.fr ")).toBe("paul@mercier.fr");
  expect(emailOf("")).toBeNull();
  const paul = {
    id: "pe_1",
    name: "Paul Mercier",
    role: "",
    companyId: "co_1",
    email: "paul@mercier.fr" as string | null,
    phone: "",
    decides: true,
    lastAt: null,
  };
  expect(Contact.create(paul)).toEqual(paul);
  expect(() => Contact.create({ ...paul, email: "paul" })).toThrow(/email/);
});
