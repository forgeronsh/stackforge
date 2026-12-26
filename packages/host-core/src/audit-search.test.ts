import type { AuditEvent } from "@stackforge/contracts/host-api";
import { expect, it } from "vitest";

import { newestFirst } from "./audit-search.ts";

it("puts a time without milliseconds where it belongs", () => {
  const event = (seq: number, at: string) => ({ seq, at }) as AuditEvent;
  const events = [
    event(1, "2026-12-25T08:23:05Z"),
    event(2, "2026-12-25T08:23:05.400Z"),
    event(3, "2026-12-25T08:23:05.400Z"),
    event(4, "2026-12-25T08:23:06Z"),
  ];
  const seqs = (before?: string) => newestFirst(events, before).map((e) => e.seq);
  expect(seqs()).toEqual([4, 3, 2, 1]);
  expect(seqs("2026-12-25T08:23:05.400Z")).toEqual([1]);
});
