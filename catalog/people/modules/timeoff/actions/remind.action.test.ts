import { expect, test } from "vitest";

import { company } from "../../../test-app.ts";
import { ask } from "./ask.action.ts";
import { tellSick } from "./tell-sick.action.ts";
import { remind } from "./remind.action.ts";
import { payrollMonth } from "../queries/payroll-month.query.ts";

test("payroll lists what is not settled, and HR reminds who can settle it", async () => {
  const { app, as, ids } = await company();
  await as.tom.run(ask, { kind: "paid", from: "2027-01-28", to: "2027-02-02" });
  await as.lea.run(tellSick, { from: "2027-01-04", to: "2027-01-05" });
  const { people, checks } = await as.julie.run(payrollMonth, { month: "2027-01" });
  expect(people).toEqual([{ personId: ids.lea, days: { sick: 2 } }]);
  expect(checks.map((c) => [c.personId, c.state])).toEqual([
    [ids.lea, "approved"],
    [ids.tom, "waiting"],
  ]);
  expect(await as.julie.run(remind, { id: checks[0]!.id })).toEqual({ told: "lea" });
  // The notification does not say why.
  expect(app.outbox["in-app"].at(-1)?.content).toMatchObject({
    title: "HR needs a document for your time off from 2027-01-04",
  });
  expect(await as.julie.run(remind, { id: checks[1]!.id })).toEqual({ told: "lea" });
  await expect(as.lea.run(remind, { id: checks[1]!.id })).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
});
