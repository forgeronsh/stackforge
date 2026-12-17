import { expect, test } from "vitest";

import { mount } from "../../../test-app.ts";
import { createNote } from "../actions/create-note.action.ts";
import { trashNote } from "../actions/trash-note.action.ts";
import { listTags } from "./list-tags.query.ts";

test("counts the tags of readable notes, the most used first", async () => {
  const app = mount();
  await app.run(createNote, { title: "A", tags: ["team", "q1"] });
  await app.run(createNote, { title: "B", tags: ["team"] });
  await app.run(createNote, { title: "C", tags: ["secret"], visibility: "private" });
  const old = await app.run(createNote, { title: "D", tags: ["old"] });
  await app.run(trashNote, { noteId: old.id });
  expect(await app.as({ profile: "reader", id: "p_bob" }).run(listTags, {})).toEqual([
    { tag: "team", count: 2 },
    { tag: "q1", count: 1 },
  ]);
  expect((await app.run(listTags, {})).map((t) => t.tag)).toContain("secret");
});
