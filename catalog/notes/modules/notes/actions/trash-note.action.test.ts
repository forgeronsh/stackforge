import { expect, test } from "vitest";

import { mount } from "../../../test-app.ts";
import { createNote } from "./create-note.action.ts";
import { pinNote } from "./pin-note.action.ts";
import { trashNote } from "./trash-note.action.ts";

test("moves a note to the trash, unpinned, once", async () => {
  const app = mount();
  app.clock.set("2027-01-10T10:00:00Z");
  const { id } = await app.run(createNote, { title: "Plan" });
  await app.run(pinNote, { noteId: id });
  const trashed = await app.run(trashNote, { noteId: id });
  expect(trashed).toMatchObject({ pinned: false, trashedAt: new Date("2027-01-10T10:00:00Z") });
  await app.run(trashNote, { noteId: id });
  expect(app.events.emitted("note.trashed")).toEqual([{ id }]);
});

test("someone else cannot trash a note", async () => {
  const app = mount();
  const { id } = await app.run(createNote, { title: "Plan" });
  await expect(
    app.as({ profile: "writer", id: "p_bob" }).run(trashNote, { noteId: id }),
  ).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
});
