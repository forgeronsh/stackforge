import { expect, test } from "vitest";

import { TicketRef } from "./ticket-ref.vo.ts";

test("a ticket is named by its number or its id", () => {
  expect(TicketRef.parse(2291)).toBe(2291);
  expect(TicketRef.parse("#2291")).toBe("#2291");
  expect(TicketRef.safeParse(0).success).toBe(false);
  expect(TicketRef.safeParse("").success).toBe(false);
});
