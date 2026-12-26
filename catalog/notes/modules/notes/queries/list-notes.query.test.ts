import { expect, test } from "vitest";

import { mount } from "../../../test-app.ts";
import { createNote } from "../actions/create-note.action.ts";
import { pinNote } from "../actions/pin-note.action.ts";
import { trashNote } from "../actions/trash-note.action.ts";
import { listNotes } from "./list-notes.query.ts";

const titles = (notes: { title: string }[]) => notes.map((n) => n.title);

test("pinned first, then the last changed", async () => {
  const app = mount();
  const first = await app.run(createNote, { title: "First" });
  await app.clock.advance(60_000);
  await app.run(createNote, { title: "Second" });
  await app.clock.advance(60_000);
  await app.run(pinNote, { noteId: first.id });
  await app.clock.advance(60_000);
  await app.run(createNote, { title: "Third" });
  expect(titles(await app.run(listNotes, {}))).toEqual(["First", "Third", "Second"]);
  expect(await app.run(listNotes, { limit: 1 })).toHaveLength(1);
});

test("a private note is listed for its author only", async () => {
  const app = mount();
  await app.run(createNote, { title: "Team plan" });
  await app.run(createNote, { title: "My diary", visibility: "private" });
  expect(titles(await app.run(listNotes, {}))).toHaveLength(2);
  expect(titles(await app.as({ profile: "reader", id: "p_bob" }).run(listNotes, {}))).toEqual([
    "Team plan",
  ]);
});

test("a program lists the team's notes, and writes its own", async () => {
  const app = mount();
  await app.run(createNote, { title: "Team plan" });
  await app.run(createNote, { title: "My diary", visibility: "private" });
  const robot = app.machine({ levels: ["read", "write"] });
  const { id, authorId } = await robot.run(createNote, { title: "Nightly report" });
  expect(authorId).toMatch(/^mch_/);
  await robot.run(pinNote, { noteId: id });
  expect(titles(await robot.run(listNotes, {}))).toEqual(["Nightly report", "Team plan"]);
});

test("filters by tag and by words, case aside", async () => {
  const app = mount();
  await app.run(createNote, { title: "Budget", body: "Numbers for Q1", tags: ["finance"] });
  await app.run(createNote, { title: "Offsite", body: "Where to go", tags: ["team", "fun"] });
  expect(titles(await app.run(listNotes, { tag: "fun" }))).toEqual(["Offsite"]);
  expect(titles(await app.run(listNotes, { tag: "Finance" }))).toEqual(["Budget"]);
  expect(titles(await app.run(listNotes, { search: "q1" }))).toEqual(["Budget"]);
  expect(titles(await app.run(listNotes, { search: "OFF" }))).toEqual(["Offsite"]);
  expect(titles(await app.run(listNotes, { search: "bugdet" }))).toEqual(["Budget"]);
  expect(await app.run(listNotes, { search: "100%" })).toEqual([]);
});

test("the trash is apart", async () => {
  const app = mount();
  const { id } = await app.run(createNote, { title: "Old" });
  await app.run(createNote, { title: "New" });
  await app.run(trashNote, { noteId: id });
  expect(titles(await app.run(listNotes, {}))).toEqual(["New"]);
  const trash = await app.run(listNotes, { trash: true });
  expect(titles(trash)).toEqual(["Old"]);
  expect(trash[0]!.trashedAt).toBeInstanceOf(Date);
});
