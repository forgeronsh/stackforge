import { action, z } from "@stackforge/sdk";

import { Note } from "../domain/entities/note.entity.ts";

export const restoreNote = action(
  {
    name: "notes.restore",
    description: "Take a note out of the trash.",
    access: "write",
    input: z.object({ noteId: z.string() }),
    output: Note,
  },
  async ({ noteId }, { notes, authorize }) => {
    const note = await notes.get(noteId);
    authorize("note.change", note);
    return notes.update(Note.restore(note));
  },
);
