import { expect, test } from "vitest";

import { senderOf, wordsOf } from "./incoming.ts";

const mail = { from: { email: "k@transalp.example" }, text: "", reply: "", attachments: [] };

test("a sender nobody knows keeps their address", () => {
  expect(senderOf(mail)).toBe("k@transalp.example");
  expect(senderOf({ from: { ...mail.from, name: "Karim" } })).toBe("Karim (k@transalp.example)");
});

test("the words come without the quote, files that are not kept are named", () => {
  const attachments = [{ filename: "plan.pdf" }, { filename: "logo.png", inlineId: "logo" }];
  expect(wordsOf({ ...mail, text: "Yes\n> Ok?", reply: "Yes", attachments })).toBe(
    "Yes\n\nFiles not kept in the CRM: plan.pdf",
  );
  expect(wordsOf({ ...mail, text: "> Ok?" })).toBe("> Ok?");
  expect(wordsOf(mail)).toBe("(An empty email)");
});
