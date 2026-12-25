import { expect, test } from "vitest";

import { Contact, nameFromEmail } from "./contact.entity.ts";

test("someone who gives no name gets one from the address", () => {
  expect(nameFromEmail("julien.arnaud@lyon.example")).toBe("Julien Arnaud");
  expect(nameFromEmail("claire@mercier.example")).toBe("Claire");
});

test("an address is kept in small letters, and a contact joins a customer", () => {
  const julien = Contact.create({
    id: "co_1",
    customerId: null,
    name: "Julien",
    email: "Julien@Lyon.example",
  });
  expect(julien.email).toBe("julien@lyon.example");
  expect(Contact.join(julien, "cu_1").customerId).toBe("cu_1");
});
