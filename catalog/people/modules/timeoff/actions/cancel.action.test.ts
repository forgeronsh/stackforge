import { expect, test } from "vitest";

import { company } from "../../../test-app.ts";
import { ask } from "./ask.action.ts";
import { cancel } from "./cancel.action.ts";
import { decide } from "./decide.action.ts";
import { calendar } from "../queries/calendar.query.ts";

const friday = { kind: "rtt", from: "2027-01-15", to: "2027-01-15" } as const;

test("a booked day is given back, and taken again within ten minutes", async () => {
  const { app, as } = await company();
  const { id } = await as.tom.run(ask, friday);
  await as.lea.run(decide, { id, approve: true });
  await expect(as.lea.run(cancel, { id })).rejects.toMatchObject({ code: "FORBIDDEN" });
  await as.tom.run(cancel, { id });
  expect((await as.tom.run(calendar, { from: friday.from, to: friday.to })).leaves).toEqual([]);
  expect((await as.tom.run(cancel, { id, undo: true })).state).toBe("approved");
  await as.tom.run(cancel, { id });
  app.clock.jump("11 minutes");
  await expect(as.tom.run(cancel, { id, undo: true })).rejects.toMatchObject({ code: "CONFLICT" });
});

test("what has started is HR's to change", async () => {
  const { app, as } = await company();
  const { id } = await as.tom.run(ask, friday);
  app.clock.set("2027-01-15T09:00:00Z");
  await expect(as.tom.run(cancel, { id })).rejects.toMatchObject({ code: "CONFLICT" });
  expect((await as.julie.run(cancel, { id })).state).toBe("cancelled");
});
