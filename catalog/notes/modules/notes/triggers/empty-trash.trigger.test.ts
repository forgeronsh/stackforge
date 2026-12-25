import { expect, test } from "vitest";

import { mount } from "../../../test-app.ts";
import { createNote } from "../actions/create-note.action.ts";
import { trashNote } from "../actions/trash-note.action.ts";
import { notes } from "../data/tables/notes.table.ts";
import { emptyTrash } from "./empty-trash.trigger.ts";

test("deletes the notes trashed 30 days ago, keeps the others", async () => {
  const app = mount();
  app.clock.set("2027-01-01T10:00:00Z");
  const old = await app.run(createNote, { title: "Old" });
  await app.run(trashNote, { noteId: old.id });
  app.clock.set("2027-01-20T10:00:00Z");
  const recent = await app.run(createNote, { title: "Recent" });
  await app.run(trashNote, { noteId: recent.id });
  await app.run(createNote, { title: "Kept" });
  app.clock.set("2027-02-01T03:00:00Z");
  await app.runJob(emptyTrash, { runId: "empty-trash@2027-02-01T03:00:00Z" });
  expect((await app.rows(notes)).map((n) => n.title).sort()).toEqual(["Kept", "Recent"]);
});
