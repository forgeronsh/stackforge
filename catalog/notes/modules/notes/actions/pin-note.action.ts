import { action, z } from "@stackforge/sdk";

import { Note } from "../domain/entities/note.entity.ts";

export const pinNote = action(
  {
    name: "notes.pin",
    description: "Pin a note at the top of the list, or unpin it.",
    access: "write",
    input: z.object({ noteId: z.string(), pinned: z.boolean().default(true) }),
    output: Note,
  },
  async ({ noteId, pinned }, { notes, authorize }) => {
    const note = await notes.get(noteId);
    authorize("note.change", note);
    return notes.update(Note.pin(note, pinned));
  },
);
