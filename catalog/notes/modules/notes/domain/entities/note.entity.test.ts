import { expect, test } from "vitest";

import { Note, type NoteRow } from "./note.entity.ts";

const now = new Date("2027-01-10T10:00:00Z");
const note = (values: Partial<NoteRow> = {}): NoteRow =>
  Note.create({
    id: "nt_1",
    authorId: "p_ada",
    title: "Weekly meeting",
    body: "",
    tags: [],
    visibility: "team",
    pinned: false,
    trashedAt: null,
    ...values,
  });

test("a note needs a title", () => {
  expect(() => note({ title: "  " })).toThrow(/too_small|at least/i);
});

test("editing keeps what is not given and drops repeated tags", () => {
  const edited = Note.edit(note({ body: "Agenda" }), {
    title: "Monday meeting",
    tags: ["Team", "team", "q1"],
  });
  expect(edited).toMatchObject({ title: "Monday meeting", body: "Agenda", tags: ["team", "q1"] });
});

test("a note in the trash cannot change or be pinned", () => {
  const trashed = note({ trashedAt: now });
  expect(() => Note.edit(trashed, { title: "New" })).toThrow(/Restore/);
  expect(() => Note.pin(trashed, true)).toThrow(/trash/);
});

test("trashing unpins, and trashing twice keeps the first date", () => {
  const trashed = Note.trash(note({ pinned: true }), now);
  expect(trashed).toMatchObject({ pinned: false, trashedAt: now });
  expect(Note.trash(trashed, new Date("2027-02-01T00:00:00Z")).trashedAt).toEqual(now);
});

test("restoring needs a note in the trash", () => {
  expect(Note.restore(note({ trashedAt: now })).trashedAt).toBeNull();
  expect(() => Note.restore(note())).toThrow(/not in the trash/);
});

test("a note expires after 30 days in the trash", () => {
  const trashed = note({ trashedAt: now });
  expect(Note.isExpired(trashed, new Date("2027-02-08T10:00:00Z"))).toBe(false);
  expect(Note.isExpired(trashed, new Date("2027-02-09T10:00:00Z"))).toBe(true);
  expect(Note.isExpired(note(), new Date("2030-01-01T00:00:00Z"))).toBe(false);
});
