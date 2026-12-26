import { expect, test } from "vitest";

import { company } from "../../../test-app.ts";
import { ask } from "../actions/ask.action.ts";
import { yearOfTimeOff } from "./year-of-time-off.query.ts";

test("a year adds up the days off, not the days at home", async () => {
  const { as, ids } = await company();
  const book = (kind: "paid" | "home", from: string, to: string) =>
    as.julie.run(ask, { kind, from, to, personId: ids.tom });
  await book("paid", "2026-07-30", "2026-08-04");
  await book("home", "2026-09-01", "2026-09-01");
  const { months } = await as.julie.run(yearOfTimeOff, { year: 2026 });
  expect(months).toEqual([0, 0, 0, 0, 0, 0, 2, 2, 0, 0, 0, 0]);
  await expect(as.lea.run(yearOfTimeOff, { year: 2026 })).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
});
