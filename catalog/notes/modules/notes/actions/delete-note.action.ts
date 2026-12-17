import { action, domainError, z } from "@stackforge/sdk";

export const deleteNote = action(
  {
    name: "notes.delete",
    description: "Delete a note in the trash for good, without waiting 30 days.",
    access: "delete",
    input: z.object({ noteId: z.string() }),
    output: z.object({ deleted: z.literal(true) }),
  },
  async ({ noteId }, { notes, authorize, audit }) => {
    const note = await notes.get(noteId);
    authorize("note.change", note);
    if (!note.trashedAt) throw domainError("CONFLICT", "Move the note to the trash first.");
    await notes.delete(noteId);
    audit.record("note.deleted", { noteId, title: note.title });
    return { deleted: true as const };
  },
);
