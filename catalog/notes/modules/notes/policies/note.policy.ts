import { policy } from "@stackforge/sdk";

import type { NoteRow } from "../domain/entities/note.entity.ts";

/**
 * Who may do what with a note. A team note is read by everyone in the app, a private one only
 * by its author. Only the author changes a note; a manager (level admin) also changes team notes.
 */
export const notePolicy = policy("note", {
  read: ({ person }, note: NoteRow) => note.visibility === "team" || note.authorId === person.id,
  change: ({ person }, note: NoteRow) =>
    note.authorId === person.id || (note.visibility === "team" && person.has("admin")),
});
