import { action, z } from "@stackforge/sdk";

import { Note } from "../domain/entities/note.entity.ts";

export const trashNote = action(
  {
    name: "notes.trash",
    description: "Move a note to the trash. It can be restored for 30 days.",
    access: "write",
    input: z.object({ noteId: z.string() }),
    output: Note,
    emits: ["note.trashed"],
  },
  async ({ noteId }, { notes, authorize, clock, events }) => {
    const note = await notes.get(noteId);
    authorize("note.change", note);
    if (note.trashedAt) return note;
    const trashed = await notes.update(Note.trash(note, clock.now()));
    events.emit("note.trashed", { id: noteId });
    return trashed;
  },
);
