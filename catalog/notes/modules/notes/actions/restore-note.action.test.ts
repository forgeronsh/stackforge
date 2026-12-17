import { expect, test } from "vitest";

import { mount } from "../../../test-app.ts";
import { createNote } from "./create-note.action.ts";
import { restoreNote } from "./restore-note.action.ts";
import { trashNote } from "./trash-note.action.ts";

test("takes a note out of the trash", async () => {
  const app = mount();
  const { id } = await app.run(createNote, { title: "Plan" });
  await app.run(trashNote, { noteId: id });
  expect((await app.run(restoreNote, { noteId: id })).trashedAt).toBeNull();
});

test("a note that is not in the trash cannot be restored", async () => {
  const app = mount();
  const { id } = await app.run(createNote, { title: "Plan" });
  await expect(app.run(restoreNote, { noteId: id })).rejects.toMatchObject({ code: "CONFLICT" });
});
