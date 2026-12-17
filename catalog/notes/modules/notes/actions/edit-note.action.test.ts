import { expect, test } from "vitest";

import { mount } from "../../../test-app.ts";
import { createNote } from "./create-note.action.ts";
import { editNote } from "./edit-note.action.ts";

test("the author changes the fields given and keeps the others", async () => {
  const app = mount();
  const { id } = await app.run(createNote, { title: "Plan", body: "Draft" });
  const edited = await app.run(editNote, { noteId: id, title: "Q1 plan", tags: ["q1"] });
  expect(edited).toMatchObject({ title: "Q1 plan", body: "Draft", tags: ["q1"] });
});

test("someone else cannot change a team note, a manager can", async () => {
  const app = mount();
  const { id } = await app.run(createNote, { title: "Plan" });
  await expect(
    app.as({ profile: "writer", id: "p_bob" }).run(editNote, { noteId: id, title: "Mine" }),
  ).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  const edited = await app
    .as({ profile: "manager", id: "p_max" })
    .run(editNote, { noteId: id, title: "Fixed" });
  expect(edited.title).toBe("Fixed");
});

test("an unknown note is not found", async () => {
  await expect(mount().run(editNote, { noteId: "nt_none", title: "X" })).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
});
