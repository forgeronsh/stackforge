import { expect, it } from "vitest";

import { toCsv } from "./export.ts";
import type { Listed } from "./walk.tsx";

const row = {
  num: "PUR-1",
  typeName: "Purchase",
  title: '=SUM(A1), "saw"',
  byId: "lea",
  status: "waiting",
  amount: 1250.5,
  days: null,
  sentAt: "2026-12-16T10:00:00.000Z",
  closedAt: null,
  waitingIds: ["ines", "camille"],
} as unknown as Listed;

it("writes a list for a spreadsheet, and never a formula", () => {
  const [head, line] = toCsv([row], (id) => `${id} M`).split("\r\n");
  expect(head).toBe("Number,Type,Title,Asked by,Status,Amount (EUR),Days,Sent,Closed,Waiting for");
  expect(line).toBe(
    `PUR-1,Purchase,"'=SUM(A1), ""saw""",lea M,In progress,1250.5,,2026-12-16,,"ines M, camille M"`,
  );
});
