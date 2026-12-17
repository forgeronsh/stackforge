import { action, z } from "@stackforge/sdk";

import { Note, NoteFields } from "../domain/entities/note.entity.ts";

export const editNote = action(
  {
    name: "notes.edit",
    description: "Change the title, text, tags or visibility of a note. Fields left out stay.",
    access: "write",
    input: NoteFields.partial().extend({ noteId: z.string() }),
    output: Note,
  },
  async ({ noteId, ...changes }, { notes, authorize }) => {
    const note = await notes.get(noteId);
    authorize("note.change", note);
    return notes.update(Note.edit(note, changes));
  },
);
