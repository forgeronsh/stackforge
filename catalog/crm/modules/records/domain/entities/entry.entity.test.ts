import { expect, test } from "vitest";

import { Entry, EXCHANGES, type EntryRow } from "./entry.entity.ts";

const entry: EntryRow = {
  id: "en_1",
  kind: "note",
  companyId: "co_1",
  dealId: null,
  personIds: [],
  authorId: "p_ada",
  at: new Date("2027-01-01T09:00:00Z"),
  title: null,
  body: "They want a phased start.",
  fromStage: null,
  toStage: null,
  sender: null,
  unproven: false,
  waiting: false,
  mailId: null,
  mailIssue: null,
  before: null,
};

test("mails, calls and meetings are exchanges, a note is not", () => {
  expect(Entry.isExchange(entry)).toBe(false);
  for (const kind of EXCHANGES) expect(Entry.isExchange({ ...entry, kind })).toBe(true);
});

test("a move keeps where the deal was, dates included", () => {
  const before = {
    stageId: "stg_lead",
    since: "2027-01-01T09:00:00.000Z" as unknown as Date,
    position: 1,
    reason: null,
    closedOn: null,
  };
  expect(Entry.create({ ...entry, kind: "change", before }).before?.since).toBeInstanceOf(Date);
});
