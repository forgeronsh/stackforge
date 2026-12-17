import { expect, test } from "vitest";

import { mount } from "../../../test-app.ts";
import { notes } from "../data/tables/notes.table.ts";
import { createNote } from "./create-note.action.ts";

test("writes a team note by default and tells the others", async () => {
  const app = mount();
  const note = await app.run(createNote, { title: "Weekly meeting", tags: ["Team", "team"] });
  expect(note).toEqual({
    id: "nt_0001",
    authorId: "p_ada",
    title: "Weekly meeting",
    body: "",
    tags: ["team"],
    visibility: "team",
    pinned: false,
    trashedAt: null,
  });
  expect(await app.rows(notes)).toHaveLength(1);
  expect(app.events.emitted("note.created")).toEqual([
    { id: "nt_0001", authorId: "p_ada", visibility: "team" },
  ]);
});

test("refuses a note without a title or with a bad tag", async () => {
  await expect(mount().run(createNote, { title: " " })).rejects.toMatchObject({
    code: "INVALID_INPUT",
  });
  await expect(
    mount().run(createNote, { title: "Plan", tags: ["two words"] }),
  ).rejects.toMatchObject({
    code: "INVALID_INPUT",
  });
});

test("a reader cannot write", async () => {
  await expect(
    mount().as({ profile: "reader" }).run(createNote, { title: "Plan" }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
});
