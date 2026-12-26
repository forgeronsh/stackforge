import { expect, test } from "vitest";

import { Message, PLAIN, tooHeavy } from "./message.entity.ts";

const at = new Date("2027-01-04T09:00:00Z");
const make = (more = {}) =>
  Message.create({ ...PLAIN, id: "ms_1", ticketId: "tk_1", kind: "out", text: "Hi", at, ...more });

test("a mail can be called back until it has left", () => {
  expect(Message.pending(make())).toBe(false);
  expect(Message.pending(make({ sendAt: at }))).toBe(true);
  expect(Message.pending(make({ sendAt: at, sentAt: at }))).toBe(false);
});

test("the files of a mail are weighed together", () => {
  const half = { key: "a", name: "a.pdf", size: 5 * 1024 * 1024, type: "application/pdf" };
  expect(tooHeavy([half, half])).toBe(false);
  expect(tooHeavy([half, half, { ...half, size: 1 }])).toBe(true);
});
