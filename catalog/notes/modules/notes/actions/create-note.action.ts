import { action } from "@stackforge/sdk";

import { Note, NoteFields } from "../domain/entities/note.entity.ts";
import { Tag } from "../domain/value-objects/tag.vo.ts";

export const createNote = action(
  {
    name: "notes.create",
    description: "Write a new note. It is shared with the team unless made private.",
    access: "write",
    input: NoteFields.extend({
      body: NoteFields.shape.body.default(""),
      tags: NoteFields.shape.tags.default([]),
      visibility: NoteFields.shape.visibility.default("team"),
    }),
    output: Note,
    emits: ["note.created"],
    cliArgs: ["title"],
  },
  async (input, { notes, ids, person, events }) => {
    const note = await notes.insert(
      Note.create({
        ...input,
        tags: Tag.unique("", input.tags),
        id: ids.next("nt"),
        authorId: person.id,
        pinned: false,
        trashedAt: null,
      }),
    );
    events.emit("note.created", {
      id: note.id,
      authorId: note.authorId,
      visibility: note.visibility,
    });
    return note;
  },
);
