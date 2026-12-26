import { expect, test } from "vitest";

import { readThread, ticketThread } from "./mail-thread.ts";

test("an address says what it is about", () => {
  expect(readThread(undefined)).toEqual({});
  expect(readThread("in_1")).toEqual({ inboxId: "in_1" });
  expect(readThread(ticketThread("tk_1"))).toEqual({ ticketId: "tk_1" });
  expect(readThread(ticketThread("tk_1", "sd_1"))).toEqual({ ticketId: "tk_1", sideId: "sd_1" });
});
