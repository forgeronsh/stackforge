import { expect, test } from "vitest";

import { fillReply } from "./fill.ts";

test("fills the names it knows and leaves the others to be seen", () => {
  const names = { customer: "Julien Arnaud", agent: "Ada Martin", ticket: 12 };
  expect(
    fillReply("Hello {{first_name}}, #{{ ticket }}, {{date}}. {{agent_first_name}}", names),
  ).toBe("Hello Julien, #12, {{date}}. Ada");
});
