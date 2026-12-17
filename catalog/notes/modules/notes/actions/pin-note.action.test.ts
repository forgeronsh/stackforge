import { expect, test } from "vitest";

import { mount } from "../../../test-app.ts";
import { createNote } from "./create-note.action.ts";
import { pinNote } from "./pin-note.action.ts";
import { trashNote } from "./trash-note.action.ts";

test("pins and unpins a note", async () => {
  const app = mount();
  const { id } = await app.run(createNote, { title: "Plan" });
  expect((await app.run(pinNote, { noteId: id })).pinned).toBe(true);
  expect((await app.run(pinNote, { noteId: id, pinned: false })).pinned).toBe(false);
});

test("a note in the trash cannot be pinned", async () => {
  const app = mount();
  const { id } = await app.run(createNote, { title: "Plan" });
  await app.run(trashNote, { noteId: id });
  await expect(app.run(pinNote, { noteId: id })).rejects.toMatchObject({ code: "CONFLICT" });
});
