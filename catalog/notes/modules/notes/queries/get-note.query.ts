import { query, z } from "@stackforge/sdk";

import { Note } from "../domain/entities/note.entity.ts";

export const getNote = query(
  {
    name: "notes.get",
    description: "One note, with its whole text.",
    access: "read",
    input: z.object({ noteId: z.string() }),
    output: Note,
  },
  async ({ noteId }, { notes, authorize }) => {
    const note = await notes.get(noteId);
    authorize("note.read", note);
    return note;
  },
);
