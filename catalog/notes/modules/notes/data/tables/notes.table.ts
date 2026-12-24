import { table } from "@stackforge/sdk";

import { Note } from "../../domain/entities/note.entity.ts";

export const notes = table("notes", {
  description: "Every note, the trashed ones included until the nightly job deletes them.",
  row: Note,
  indexes: [["authorId"], ["trashedAt"]],
  search: { title: 5, body: 1 },
});
