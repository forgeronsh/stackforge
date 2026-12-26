import { expect, test } from "vitest";

import { company } from "../../../test-app.ts";
import { ask } from "./ask.action.ts";
import { decide } from "./decide.action.ts";
import { saveRules } from "./save-rules.action.ts";
import { toDecide } from "../queries/to-decide.query.ts";
import { changePerson } from "../../directory/actions/change-person.action.ts";

const friday = { kind: "rtt", from: "2027-01-15", to: "2027-01-15" } as const;

test("the manager answers, and the person is told", async () => {
  const { app, as } = await company();
  const { id } = await as.tom.run(ask, { ...friday, note: "Moving house" });
  expect(await as.lea.run(toDecide, {})).toMatchObject([
    { id, name: "Tom Garnier", note: "Moving house", left: null },
  ]);
  expect(await as.camille.run(toDecide, {})).toEqual([]);
  await as.lea.run(decide, { id, approve: false, comment: "Inventory day" });
  expect(app.outbox["in-app"].at(-1)).toMatchObject({
    to: "tom",
    content: { title: "Your time off from 2027-01-15 is declined", body: "Inventory day" },
  });
  await expect(as.lea.run(decide, { id, approve: true })).rejects.toMatchObject({
    code: "CONFLICT",
  });
});

test("nobody answers their own request", async () => {
  const { as } = await company();
  const { id } = await as.lea.run(ask, friday);
  await expect(as.lea.run(decide, { id, approve: true })).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  await expect(as.tom.run(decide, { id, approve: true })).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  const own = await as.julie.run(ask, friday);
  await expect(as.julie.run(decide, { id: own.id, approve: true })).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
});

test("without a manager above, it is HR's", async () => {
  const { as, ids } = await company();
  const { id } = await as.camille.run(ask, friday);
  expect((await as.julie.run(toDecide, {})).map((l) => l.id)).toEqual([id]);
  await as.julie.run(decide, { id, approve: true });
  await as.julie.run(changePerson, {
    personId: ids.julie,
    field: "managerId",
    to: null,
    on: "2027-01-01",
  });
  const own = await as.julie.run(ask, friday);
  expect((await as.julie.run(decide, { id: own.id, approve: true })).state).toBe("approved");
});

test("the company may leave every answer to HR", async () => {
  const { as } = await company();
  await as.julie.run(saveRules, { decide: "hr" });
  const { id } = await as.tom.run(ask, friday);
  expect(await as.lea.run(toDecide, {})).toEqual([]);
  await expect(as.lea.run(decide, { id, approve: true })).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  expect(await as.julie.run(toDecide, {})).toHaveLength(1);
});
