import { expect, test } from "vitest";

import { fillReply } from "../../../../shared/fill.ts";
import { SavedReply } from "./saved-reply.entity.ts";

test("each use is counted", () => {
  const reply = SavedReply.create({ id: "sr_1", name: "Hi", folder: "", text: "Hello", uses: 2 });
  expect(SavedReply.used(reply).uses).toBe(3);
});

test("a reply is filled with what is known, and keeps what it does not know in sight", () => {
  expect(
    fillReply("Hello {{first_name}}, about #{{ticket}}: {{amount}}.\n{{agent_first_name}}", {
      customer: "Julien Arnaud",
      agent: "Tom Garnier",
      ticket: 2291,
    }),
  ).toBe("Hello Julien, about #2291: {{amount}}.\nTom");
});
