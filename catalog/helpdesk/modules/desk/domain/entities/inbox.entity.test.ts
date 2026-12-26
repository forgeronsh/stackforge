import { expect, test } from "vitest";

import { Inbox } from "./inbox.entity.ts";

const support = Inbox.create({
  id: "in_1",
  name: "Support",
  address: "support@moreau.example",
  signature: "",
  position: 0,
});

test("a reply carries the signature of its inbox, when there is one", () => {
  expect(Inbox.signed(support, "Hello")).toBe("Hello");
  expect(Inbox.signed({ ...support, signature: "Atelier Moreau" }, "Hello")).toBe(
    "Hello\n\nAtelier Moreau",
  );
});

test("an inbox needs a real address", () => {
  expect(() => Inbox.create({ ...support, address: "support" })).toThrow(/[Ii]nvalid|[Tt]oo/);
});
