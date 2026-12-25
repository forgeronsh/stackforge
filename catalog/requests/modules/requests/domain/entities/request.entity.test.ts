import { expect, test } from "vitest";

import { DEFAULT_TYPES } from "../../../../shared/flow/defaults.ts";
import { flowOf } from "../../../../shared/flow/flow.ts";
import { draftOf, Request, type RequestRow } from "./request.entity.ts";

const type = DEFAULT_TYPES.find((t) => t.id === "purchase")!;
const now = new Date("2027-01-04T09:00:00Z");
const values = { title: "Saw", amount: "900", why: "Broken" };
const who = {
  manager: ["ines"],
  owner: ["ines"],
  finance: ["sofia"],
  direction: ["camille"],
  it: ["hugo"],
  hr: ["nadia"],
  office: ["ines"],
};
const send = (row: RequestRow, before: Record<string, string> = {}) =>
  Request.send(row, { num: "PUR-1", steps: flowOf(row.rules, row.after, row, who), before, now });
const yes = (by: string) => ({ by, ok: true, at: now.toISOString(), note: null });

const draft = Request.write(draftOf(type, { id: "rq_1", personId: "lea" }), values, []);

test("reads its title and its amount in the answers", () => {
  expect(draft).toMatchObject({ title: "Saw", amount: 900, status: "draft", waitingIds: [] });
  const sent = send(draft);
  expect(sent).toMatchObject({ status: "waiting", round: 1, waitingIds: ["ines"] });
  expect(() => Request.write(sent, values, [])).toThrow(/no longer be changed/);
});

test("a change of the answers asks everyone again, a new file does not", () => {
  const approved = Request.answer(send(draft), "m", yes("ines"), now);
  expect(approved.waitingIds).toEqual(["sofia"]);
  const back = Request.sendBack(approved, "sofia");
  expect(back).toMatchObject({ status: "sent-back", backById: "sofia", waitingIds: [] });
  const file = { key: "up/lea/1", name: "Quote.pdf", size: 10 };
  expect(send(Request.write(back, values, [file]), values)).toMatchObject({
    round: 2,
    waitingIds: ["sofia"],
    backById: null,
  });
  const other = Request.write(back, { ...values, amount: "800" }, []);
  expect(send(other, values).waitingIds).toEqual(["ines"]);
});

test("the same answer twice gives the same request", () => {
  const sent = send(draft);
  const once = Request.answer(sent, "m", yes("ines"), now);
  expect(Request.answer(once, "m", yes("ines"), now)).toBe(once);
});

test("what is over stays over", () => {
  const gone = Request.withdraw(send(draft), now);
  expect(gone).toMatchObject({ status: "withdrawn", waitingIds: [], closedAt: now });
  expect(() => Request.withdraw(gone, now)).toThrow(/over/);
  expect(() => Request.sendBack(gone, "ines")).toThrow(/no longer/);
  expect(Request.answer(gone, "m", yes("ines"), now)).toBe(gone);
});
