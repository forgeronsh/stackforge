import { expect, test } from "vitest";

import { Note } from "./note.entity.ts";

const note = {
  id: "nt_1",
  requestId: "rq_1",
  byId: "ada",
  text: "Can you add a quote?",
  kind: "comment" as const,
  at: new Date("2027-01-01T09:00:00Z"),
};

test("a comment has words", () => {
  expect(Note.isComment(Note.create(note))).toBe(true);
  expect(Note.isComment(Note.create({ ...note, kind: "event" }))).toBe(false);
  expect(() => Note.create({ ...note, text: "  " })).toThrow(/text/);
});
