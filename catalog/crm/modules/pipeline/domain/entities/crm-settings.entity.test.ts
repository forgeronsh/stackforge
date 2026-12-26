import { expect, test } from "vitest";

import { CrmSettings, DEFAULT_SETTINGS } from "./crm-settings.entity.ts";

test("changes what is given, and keeps one of each reason", () => {
  const next = CrmSettings.change(DEFAULT_SETTINGS, {
    reasons: ["Price", " price ", "Too far"],
    replyTo: "sales@moreau.example",
  });
  expect(next.reasons).toEqual(["Price", "Too far"]);
  expect(next).toMatchObject({ currency: "EUR", replyTo: "sales@moreau.example" });
});

test("refuses a currency or an address that is not one", () => {
  expect(() => CrmSettings.change(DEFAULT_SETTINGS, { currency: "euro" })).toThrow(/three letters/);
  expect(() => CrmSettings.change(DEFAULT_SETTINGS, { replyTo: "sales" })).toThrow(/replyTo/);
});
