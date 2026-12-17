import { expect, test } from "vitest";

import { mount } from "../../../test-app.ts";
import { createNote } from "../actions/create-note.action.ts";
import { getNote } from "./get-note.query.ts";

test("reads a note, and a private one only for its author", async () => {
  const app = mount();
  const { id } = await app.run(createNote, {
    title: "Diary",
    body: "Dear diary",
    visibility: "private",
  });
  expect((await app.run(getNote, { noteId: id })).body).toBe("Dear diary");
  await expect(
    app.as({ profile: "manager", id: "p_max" }).run(getNote, { noteId: id }),
  ).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
});
