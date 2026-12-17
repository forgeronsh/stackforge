import { expect, test } from "vitest";

import { mount } from "../../../test-app.ts";
import { notes } from "../data/tables/notes.table.ts";
import { createNote } from "./create-note.action.ts";
import { deleteNote } from "./delete-note.action.ts";
import { trashNote } from "./trash-note.action.ts";

test("deletes a note in the trash for good, and keeps a record", async () => {
  const app = mount();
  const { id } = await app.run(createNote, { title: "Old plan" });
  await app.run(trashNote, { noteId: id });
  expect(await app.run(deleteNote, { noteId: id })).toEqual({ deleted: true });
  expect(await app.rows(notes)).toHaveLength(0);
  expect(app.records).toMatchObject([
    { event: "note.deleted", details: { noteId: id, title: "Old plan" } },
  ]);
});

test("a note must be in the trash first", async () => {
  const app = mount();
  const { id } = await app.run(createNote, { title: "Plan" });
  await expect(app.run(deleteNote, { noteId: id })).rejects.toMatchObject({ code: "CONFLICT" });
});

test("deleting needs the delete level", async () => {
  const app = mount();
  const { id } = await app.run(createNote, { title: "Plan" });
  await app.run(trashNote, { noteId: id });
  await expect(
    app.as({ id: "p_ada", levels: ["read", "write"] }).run(deleteNote, { noteId: id }),
  ).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
});
